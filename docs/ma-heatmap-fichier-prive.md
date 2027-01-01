# « Ma heatmap » en fichier privé par utilisateur (PMTiles)

**Statut : en prod pour tous les comptes depuis le 2026-11-11.** Le flag
`MY_HEATMAP_FILES_ENABLED` est faux par défaut dans le code, vrai par défaut dans
`scripts/deploy-prod.sh`. Remplace le chargement de toutes les traces
d'un utilisateur en un seul JSON (`GET /me/activities?limit=5000`) pour dessiner
« Ma heatmap » sur `/map`. `/me/activities` reste le chemin de repli tant que le
fichier d'un utilisateur est absent, périmé ou que le flag est coupé.

Docs liées : [`privacy-model.md`](privacy-model.md),
[`heatmap-pipeline.md`](heatmap-pipeline.md) (pointeur CAS de la heatmap
communautaire), [`gdpr-deletion-runbook.md`](gdpr-deletion-runbook.md).

---

## 1. Le problème

Sans fichier, un gros compte télécharge des dizaines de Mo de JSON (~10 Mo gzip)
en une requête, et le navigateur parse puis ingère tout ce GeoJSON dans une
source MapLibre `geojson` (worker + index en mémoire) avant d'afficher quoi que
ce soit. Le cache compact `activities.display_geojson` (migration 0067) et
l'épissage du JSON en cache (`me_activities._compact_feature_json`) réduisent le
coût serveur, mais le volume reste **linéaire en nombre de sorties** : au-delà du
plafond `limit=5000`, on ne voit qu'une partie de ses traces.

## 2. Format retenu : un PMTiles par utilisateur

| | **PMTiles (vector tiles)** | Blob GeoJSON précompressé |
|---|---|---|
| Octets transférés à l'ouverture | uniquement les tuiles de la vue (en-tête 16 Ko + répertoires + ~10–20 tuiles) | tout le corpus, quelle que soit la vue |
| Croissance avec le nombre de sorties | ~constante par vue (tippecanoe simplifie / regroupe aux bas zooms) | linéaire (36 Mo → ~200 Mo à 14 k) |
| Coût navigateur | MapLibre décode des tuiles MVT dans ses workers, comme la heatmap communautaire | `JSON.parse` + indexation geojson-vt de tout le corpus |
| Plafond 5 000 | aucun — le fichier contient **toutes** les sorties | conservé (sinon payload ingérable) |
| Outillage | tippecanoe déjà dans l'image (job `build_pmtiles`), protocole `pmtiles://` déjà enregistré (`frontend/lib/pmtiles-protocol.ts`) | trivial |
| Patch local (correction de sport) | impossible dans la tuile → la popup lit le sport dans la liste | `setData` sur la feature |

Le blob précompressé ne règle que le coût serveur ; il ne règle ni le volume ni
le parse côté navigateur. **PMTiles**.

Contenu du fichier, construit depuis `activities.display_geojson` (géométrie
déjà découpée aux trous GPS, Douglas-Peucker 2 m, 5 décimales) :

- couche unique `activities`, une feature par sortie, propriétés **`id` et
  `sport` seulement** (le reste vient de la liste, §4) ;
- zooms 4 → 14 (au-delà, MapLibre sur-zoome la tuile 14 : la précision du cache
  est ~1 m, rien à gagner) ;
- `--drop-densest-as-needed` (budget tippecanoe de 500 Ko/tuile) : quand une
  tuile déborde, tippecanoe garde les traces les plus « isolées » et jette
  celles qui se superposent aux autres. Mesuré (§8) : à 2 300 sorties, une
  seule tuile à z9 et une à z10 sont élaguées, **rien à partir de z11** ; à
  14 000 sorties concentrées autour de 5 domiciles, élagage au cœur jusqu'à
  z12, **z13–z14 toujours complets**. Les traces jetées sont recouvertes par
  leurs voisines : visuellement identique, et la liste latérale contient
  toujours toutes les sorties.

À côté, un **résumé JSON** versionné (`summary.json`, gzip) porte la liste qui
alimente la barre latérale : par sortie `id, name, sport, distance_m,
elevation_gain_m, moving_time, activity_date, created_at, undated, provider,
provider_activity_id, sport_is_default`, plus `bbox`, `center` et `start`
(calculés au build, pour `fitBounds` / le saut vers la dernière sortie) — sans
aucune coordonnée de trace. Les coordonnées complètes d'une sortie ne sont
chargées qu'à sa sélection (`GET /me/activities/{id}`, déjà existant).

## 3. Stockage : un bucket GCS **privé et dédié**

- **Bucket dédié `common-trails-my-heatmap-${ENV}`** — jamais le bucket
  public `common-trails-heatmap-${ENV}` relayé sur `chemins-communs.fr/tiles` :
  ces traces ne sont **pas masquées** (pas de `TRACE_MASK_METERS`) et partent
  du domicile des utilisateurs.
- Garde-fous, assertés par `scripts/deploy-prod.sh` (étape « 0b ») **à chaque
  déploiement où `MY_HEATMAP_FILES_ENABLED=true`** — flag coupé, l'étape est
  sautée (aucun appel bucket/IAM, l'infra prod est inchangée) : création si absent, `uniform-bucket-level-access`,
  **`public-access-prevention = enforced`** (GCS refuse alors tout ACL ou
  binding `allUsers` / `allAuthenticatedUsers`), et un seul binding :
  `roles/storage.objectAdmin` pour le SA runtime `common-trails-api@`.
  Le déploiement **échoue** si le bucket n'est pas `enforced`.
- Même étape, pour que les **jobs** (drain après import, `backfill --enqueue`)
  puissent planifier la reconstruction sur le worker : le SA `common-trails-jobs@`
  reçoit `roles/cloudtasks.enqueuer` **sur la seule file** `artefact-rebuild` et
  `roles/iam.serviceAccountUser` **sur le seul SA** `common-trails-tasks-invoker@`.
  Non bloquant : en cas d'échec le déploiement avertit, et le fichier se
  reconstruit à la prochaine visite du compte.
- Garde-fou applicatif : le service refuse de démarrer l'écriture si
  `MY_HEATMAP_BUCKET` est égal à `HEATMAP_GCS_BUCKET` / `HEATMAP_ARTEFACTS_BUCKET`,
  n'envoie jamais `predefined_acl`, et pose `Cache-Control: private, no-store`
  sur les objets.
- **Soft delete GCS désactivé** sur ce bucket (`--soft-delete-duration=0` /
  `--clear-soft-delete`) : un fichier supprimé (RGPD, version remplacée) ne
  reste pas récupérable 7 jours.
- **Une seule version stockée** : la précédente est effacée dès que la nouvelle
  est publiée, car elle peut contenir une sortie que son propriétaire vient de
  supprimer. Une carte restée ouverte passe seule à la version courante (§4).
- Arborescence : `users/{user_id}/{version}.pmtiles` et
  `users/{user_id}/{version}.summary.json` — objets **immuables**.

## 4. Accès : proxy Range du backend (pas d'URL signée)

Deux options étaient sur la table :

| | **Proxy Range same-origin** (retenu) | URL signée V4 courte |
|---|---|---|
| Auth | cookie httpOnly existant, vérifié à **chaque** requête | porteur de l'URL (fuite = accès jusqu'à expiration) |
| Révocation (suppression de compte, fusion) | immédiate | à l'expiration de l'URL |
| CORS | aucun (même origine que l'API en prod) | CORS Range/ETag à poser sur le bucket privé |
| Bloqueurs | aucun | `storage.googleapis.com` est bloqué par certains bloqueurs / Firefox (raison du relais first-party `chemins-communs.fr/tiles`) |
| Cache navigateur | URL stable par version → `Cache-Control: private, max-age=1 an, immutable` : la 2ᵉ ouverture de `/map` ne retélécharge rien | URL différente à chaque signature → pas de cache |
| Expiration à gérer côté front | non | oui (re-signer en cours de session) |
| Coût | les octets transitent par le service web (512 Mi, 1 instance) | GCS sert directement |

Le volume par vue est faible (quelques centaines de Ko), le cache navigateur
absorbe les rechargements : le proxy est le meilleur compromis à l'échelle
actuelle. Si le trafic grossit, l'URL signée reste possible sans changer le
format (le front passe par une `Source` pmtiles custom, un seul endroit à
changer).

Endpoints (`backend/app/api/me_heatmap.py`) :

- `GET /me/heatmap/manifest` → `{status, version, tiles_url, summary_url,
  activity_count, built_at}` où `status ∈ ready | stale | missing | disabled`.
  Le front n'ouvre le fichier **que si `ready`** ; sinon `/me/activities`.
  `stale` donne aussi `tiles_url`, pour une carte déjà ouverte.
  Un `stale`/`missing` (flag actif) **replanifie** un build : auto-réparation
  si un chemin d'invalidation a été oublié.
- `GET /me/heatmap/{version}.pmtiles` — `Range` obligatoire, borné à 8 Mo,
  réponse `206` + `Content-Range`. Le chemin GCS est construit **depuis
  l'utilisateur authentifié**, jamais depuis l'URL : la version d'un autre
  utilisateur donne 404.
- `GET /me/heatmap/{version}.summary.json` — le résumé, gzip.

Côté front : une `Source` pmtiles (`CredentialedRangeSource`,
`frontend/lib/my-heatmap-file.ts`) qui fait ses `fetch` avec `credentials: 'include'`, ajoutée au `Protocol` déjà
enregistré. Les trois couches `user-activities-{glow,line,hit}` gardent leurs
ids (handlers de survol/clic, bascule de visibilité, ordre au-dessus de la
heatmap communautaire inchangés) ; seule leur source passe de `geojson` à
`vector`.

Un fichier remplacé est effacé aussitôt, même sous une carte ouverte : sur un
404, la `Source` relit le manifest, passe à la version courante et fait relire
l'en-tête à pmtiles (`EtagMismatch`).

## 5. Versionnement : objet immuable + pointeur en base

Même idée que le pointeur CAS de la heatmap communautaire
(`build_pmtiles._publish_pointer_cas`), mais le pointeur vit **en Postgres**,
dans la même base que les données, ce qui rend la détection de péremption
exacte et transactionnelle. Table `my_heatmap_files` (migration 0068) :

| colonne | rôle |
|---|---|
| `user_id` (PK) | |
| `data_rev` | compteur incrémenté par **trigger** à chaque changement visible des activités de l'utilisateur |
| `built_rev` | `data_rev` capturé au début du build publié |
| `version`, `activity_count`, `pmtiles_bytes`, `summary_bytes`, `built_at` | le fichier publié |
| `previous_version` | version remplacée, jamais servie ; rempli = il reste des objets à effacer, NULL une fois l'effacement fait |
| `share_version`, `share_pmtiles_bytes`, `share_activity_count` | l'artefact partagé (§10, migration 0069) |
| `dirty_at`, `last_error` | exploitation (`last_enqueued_at` existe mais rien ne l'écrit) |

`status = ready` ⇔ `version IS NOT NULL AND built_rev = data_rev`.

Build (`my_heatmap_files.build_for_user`) :

1. lire `rev0 = data_rev` ;
2. streamer les activités (même filtre que `/me/activities`, sans limite) →
   NDJSON + résumé ;
3. `tippecanoe` → `.pmtiles` ; upload des deux objets sous une **nouvelle**
   version `r{rev0}-{16 hex}` ;
4. **CAS** : `UPDATE … SET version=…, built_rev=rev0 WHERE user_id=… AND
   built_rev < rev0 AND data_rev >= rev0`. Perdu (un build plus récent a publié) → on supprime nos
   objets. Gagné → on efface la version remplacée et toutes celles d'un `rev` plus
   ancien. Si le stockage refuse, `previous_version` reste rempli et la tâche
   quotidienne redemande l'effacement (§6.2).

Si les données changent pendant le build, `data_rev > rev0` : le fichier
publié est immédiatement `stale`, et le changement a lui-même planifié un
nouveau build.

## 6. Invalidation

### 6.1 Péremption : trigger Postgres (exhaustif par construction)

Trois triggers `FOR EACH STATEMENT` avec tables de transition sur `activities`
(`INSERT`, `UPDATE`, `DELETE`) incrémentent `data_rev` de chaque `user_id`
touché — ancien **et** nouveau propriétaire pour un `UPDATE` de `user_id`
(fusion de comptes). L'`UPDATE` ne compte que si une colonne affichée change
(`user_id, sport, name, display_geojson, distance_m,
elevation_gain_m, moving_time, activity_date, created_at, provider,
provider_activity_id, source`, plus `geometry_geojson` seulement
quand le cache `display_geojson` est NULL — comparer deux gros textes TOAST à
chaque UPDATE doublerait les I/O de géométrie sur db-f1-micro, et tout écrivain
de géométrie réécrit aussi le cache).

**Inertes tant que la fonctionnalité n'est pas utilisée** : les triggers lisent
d'abord `my_heatmap_config.enabled` et ne font rien (aucune écriture, aucun
verrou) tant qu'il est faux — flag coupé, chaque écriture sur `activities` se
comporte exactement comme avant la migration. Le premier build l'active, avant
de lire `data_rev`, sous `LOCK TABLE activities IN SHARE MODE` (attend les
transactions d'écriture en cours, `lock_timeout` 5 s, une seule fois ; en cas de délai, le build échoue proprement et sera relancé) : aucune
écriture « non comptée » ne peut être commitée après le snapshot d'un fichier. Une fois actifs, l'upsert verrouille la ligne
`my_heatmap_files` de l'utilisateur jusqu'au commit (deux ingestions
concurrentes du même utilisateur se sérialisent) ; les lignes sont verrouillées
dans l'ordre des `user_id`, donc pas d'interblocage entre deux instructions
multi-utilisateurs.

C'est le point clé : **ORM, SQL brut, update en masse, cascade** — tous les
chemins d'écriture passent par là, y compris ceux qu'on oubliera d'ajouter
demain. Un fichier ne peut pas être servi `ready` avec des données périmées.

### 6.2 Reconstruction : planification hors requête, débouncée par utilisateur

- **Hook de session SQLAlchemy** (`after_flush` → `after_commit`) : toute
  `Activity` ajoutée, modifiée (colonne affichée) ou supprimée via l'ORM
  planifie un build pour son propriétaire **après commit** (rien sur rollback).
  Couvre : tous les ingests de `services/ingest.py` (fichier, archive),
  la promotion de doublon (`_promote_activity_to_community`),
  la suppression (`activity_deletion.py`), la correction de sport
  (`activity_sport.py`).
- **Appels explicites** là où l'ORM est contourné : fusion de comptes
  (`account_merge.py` : `UPDATE` en masse + `DELETE` SQL → rebuild du
  survivant, suppression du fichier de l'absorbé), suppression RGPD (CLI,
  objets **et** ligne supprimés — §7).
- **Débounce** : tâche Cloud Tasks nommée `my-heatmap-{user}-{fenêtre}` sur la
  file existante `common-trails-artefact-rebuild-${ENV}` (pas de nouvelle file
  à créer), programmée à la fin de la fenêtre (`MY_HEATMAP_DEBOUNCE_S`, 60 s par
  défaut). Une rafale d'imports dans la même fenêtre = un seul build ; le worker
  ne fait rien si `built_rev = data_rev`. Handler :
  `POST /internal/my-heatmap/rebuild` sur le **worker** (2 Gi), OIDC comme les
  autres.
- Sans Cloud Tasks (dev local) : `threading.Timer` débouncé en process. En
  `TEST_MODE` : no-op (les tests appellent le build directement).
- Filets : le manifest replanifie un build quand il voit `stale`/`missing` ; et
  chaque jour, le job `resync-reminder` (`schedule_overdue`) le redemande pour
  tout fichier encore périmé ou dont la version remplacée n'est pas effacée — sans
  lui, une reconstruction ratée après une suppression attendrait la visite suivante.

## 7. RGPD et fusion

- Suppression de compte (runbook manuel) : nouvelle étape
  `python -m app.cli.my_heatmap_files delete --user-id …` — supprime **tous**
  les objets `users/{id}/` et la ligne. Le trigger ne suffit pas (il marque
  périmé, il ne supprime rien).
- `python -m app.cli.my_heatmap_files sweep-orphans` (d'abord avec `--dry-run`) : supprime les préfixes
  `users/{id}/` et `shares/{id}/` dont l'utilisateur n'existe plus (filet si
  l'étape est oubliée), et les objets `shares/{id}/` d'un utilisateur dont le
  partage n'existe plus.
- Le lien partagé (§10) : `delete` supprime d'abord la ligne
  `my_heatmap_shares` (404 immédiat), puis `users/{id}/` **et** `shares/{id}/`.
  La FK `ON DELETE CASCADE` vers `users` tue aussi le lien si la ligne
  utilisateur est supprimée avant.
- Fusion : le fichier de l'absorbé est supprimé, celui du survivant
  reconstruit ; le lien partagé de l'absorbé est supprimé (le survivant n'en
  hérite pas).

## 8. Mesures (données synthétiques, 2026-11-09)

Corpus : `backend/scripts/bench_my_heatmap.py` — sorties de ~40 km (~600 points
d'affichage avec altitude), toutes parties de 5 « domiciles » autour de
Montpellier (densité pire que réelle : tout se superpose). Le JSON synthétique à
2 300 sorties pèse 34,7 Mo bruts / 11,1 Mo gzip. Octets d'une vue : `frontend/scripts/bench-my-heatmap-view.mjs`
(le client pmtiles du navigateur, fenêtre 1440×900, tuiles 512 px). Conteneur
amd64 émulé sur arm64 : les temps serveur absolus sont pessimistes, les ratios
sont ce qui compte.

| | 2 300 sorties | 14 000 sorties |
|---|---|---|
| **JSON** `/me/activities?limit=5000` | 34,7 Mo bruts, **11,1 Mo gzip**, 2,4 s serveur | 75,4 Mo bruts, **24,1 Mo gzip**, 4,9 s serveur — **5 000 sorties seulement** |
| **Fichier** : build (tippecanoe, worker) | 7,6 s → PMTiles 19,1 Mo | 44 s → PMTiles 79 Mo |
| manifest + résumé (gzip) | 155 Ko | 943 Ko |
| tuiles vue z13 (ouverture par défaut) | 356 Ko (9 requêtes Range) | 2,0 Mo (9 requêtes) |
| tuiles vue z10 / z8 | 900 Ko / 487 Ko | 913 Ko / 422 Ko |
| **Total ouverture `/map` (z13)** | **~0,5 Mo** (÷ 22) | **~3 Mo** (÷ 8, et les 14 000 sorties) |
| ≈ temps de transfert à 20 Mbit/s | JSON 4,4 s → fichier 0,2 s | JSON 9,6 s → fichier 1,2 s |
| Requête Range 16 Ko (proxy, serveur) | ~6 ms | ~4 ms |

Non mesuré ici mais à l'avantage du fichier : côté navigateur, le chemin JSON
fait ensuite `JSON.parse` de 35–75 Mo puis l'indexation geojson-vt de tout le
corpus ; le chemin fichier décode quelques tuiles MVT dans les workers MapLibre.
Une deuxième ouverture de `/map` sans changement ne retélécharge rien (versions
immuables, `Cache-Control: private, immutable`).

Le résumé (sidebar) devient le poste dominant à 14 000 sorties (943 Ko gzip) ;
s'il gêne, le paginer ou le charger après les tuiles est une suite possible.

## 9. Déploiement

- Flag : `MY_HEATMAP_FILES_ENABLED=true` dans `.github/workflows/deploy-gcp.yml` et par
  défaut dans `scripts/deploy-prod.sh`, qui crée et asserte le bucket privé (étape 0b).
  `MY_HEATMAP_FILES_USERS="<uuid>;<uuid>"` limiterait la fonction à quelques comptes.
- Tout reconstruire : **`backfill --enqueue`** depuis un job. Les jobs tournent sous
  `common-trails-jobs@`, **sans accès** au bucket privé : un build dans le job échoue
  en 403. `--enqueue` planifie chaque reconstruction sur le worker (compte de service
  de l'API), comme le hook ORM :

   ```bash
   gcloud run jobs execute common-trails-ingest-pending-archives-prod \
     --region=europe-west1 --account=<compte prod> --project=common-trails \
     --args=-m,app.cli.my_heatmap_files,backfill,--enqueue,--pace,1 --wait
   ```

- `delete` (RGPD) et `sweep-orphans` écrivent aussi dans le bucket : depuis un
  job ils échouent de même (voir [`gdpr-deletion-runbook.md`](gdpr-deletion-runbook.md)).
- Retour arrière : passer le flag à `false` et redéployer → manifest `disabled` → le
  front repasse sur `/me/activities` sans être reconstruit.

## 10. Partage de « Ma heatmap » (implémenté)

Décision de Paul : partage **activé par l'utilisateur**. Un bouton « Partager ma
heatmap » crée un lien à **jeton aléatoire impossible à deviner** ; désactivé par
défaut, révocable. Même flag (`MY_HEATMAP_FILES_ENABLED`
+ liste blanche) : flag coupé, tout lien répond 404 et la création est refusée
(la révocation reste toujours possible).

Code : `app/services/my_heatmap_share.py` (jeton, statut, révocation,
résolution), `app/api/me_heatmap.py` (`GET|POST|DELETE /me/heatmap/share`,
côté propriétaire), `app/api/shared_heatmap.py` (`/s/{jeton}/…`, public),
`app/services/pmtiles_reader.py` + `mvt_raster.py` (lecture de tuile et rendu
PNG sans dépendance), migration 0069, `frontend/components/map/MyHeatmapShare.tsx`
(menu Calques, sous « Ma heatmap »).

### 10.1 Deux artefacts, jamais le même objet

| | privé | partagé |
|---|---|---|
| géométrie | `display_geojson` **non masquée** | **masquée** comme la carte publique : `trace_privacy.mask_endpoints` (rayon `TRACE_MASK_METERS`) sur les **points GPS bruts** (`display_coords`, ou le JSON passé par les mêmes étapes — `raw_trace_display.prepared_coords` + `break_long_jumps`, exactement la chaîne de la carte publique), puis Douglas-Peucker 2 m / 5 décimales, avant tippecanoe |
| traces incluses | toutes | **datées** et de provenance **`manual_upload`** seulement (voir ci-dessous) |
| objets | `users/{id}/{v}.pmtiles` | `shares/{id}/{v}.pmtiles` (même bucket privé, préfixe distinct) |
| propriétés des tuiles | `id`, `sport` | `sport` seulement (pas d'id d'activité, pas de nom) |
| lecture | proxy authentifié, pas de CORS | `/s/{jeton}/…`, **CORS `*`**, sans cookie |

Le build partagé est un second passage du même `build_for_user` (même `rev0`,
même CAS — colonnes `share_version`, `share_pmtiles_bytes`,
`share_activity_count`), donc **même invalidation** (triggers, hook de session,
fusion, manifest) ; il n'est fait que pour les utilisateurs qui ont un partage
actif. Révocation, fusion et suppression RGPD suppriment aussi `shares/{id}/`.

Précisions d'implémentation :

- **Masquage sur les points bruts, pas sur `display_geojson`.** Les zones
  d'extrémité de `mask_endpoints` sont construites sur les positions
  enregistrées (ancres distinctes, `MIN_ANCHORS`…) : sur une ligne déjà
  simplifiée, un premier point périmé aligné avec la route ferait disparaître
  le domicile des ancres. Le passage partagé relit donc la géométrie brute —
  une seconde lecture en flux (`_write_share_inputs`), **uniquement pour les
  utilisateurs qui partagent**. Une écriture entre les deux lectures bumpe
  `data_rev` > `rev0` : le fichier publié est aussitôt périmé et reconstruit,
  comme pour la lecture principale.
- **Traces exclues du partage** (restent dans la vue privée) :
  - **sans date** — en pratique des itinéraires planifiés jamais roulés ;
    même règle que la carte commune (`community_eligible_conditions`), et la
    vue privée les marque déjà « non publiques » ;
  - **Strava API** (`source = 'strava_api'`) et provenance inconnue (`NULL`,
    issues de l'ancien import API) — la politique API Strava réserve ces
    données à la vue **du propriétaire** (`app/services/provenance.py`) ; un
    lien partagé les montrerait à des tiers. Un utilisateur dont toutes les
    sorties viennent de l'API Strava partage donc une heatmap vide (l'UI le
    dit et affiche le nombre de sorties partagées) ; ré-importer son archive
    Strava les rend partageables.
  - `contribute_heatmap` n'est **pas** requis : c'est le consentement à
    alimenter la carte commune ; partager sa propre heatmap est un opt-in
    distinct.
- `source` rejoint les colonnes surveillées par les triggers (migration 0069
  recrée la fonction `UPDATE`) : la promotion d'un doublon réécrit `source`.
- Révocation pendant un build : la transaction du CAS verrouille la ligne
  `my_heatmap_shares` (`FOR SHARE`) et n'enregistre `share_version` que si elle
  existe encore ; sinon le build supprime son objet partagé. Une révocation
  concurrente attend le commit du CAS puis efface elle-même pointeur et objets.
  Filet : `sweep-orphans` supprime aussi les objets `shares/{id}/` d'un
  utilisateur sans partage actif ; et si une route `/s/` trouve le pointeur
  vers un objet disparu, elle l'efface et replanifie un build (auto-réparation).
- Changer `TRACE_MASK_METERS` ou l'algorithme de masquage ne bumpe pas
  `data_rev` : il faut reconstruire tous les fichiers partagés, sinon ils gardent
  l'ancien masque. `backfill --force` le fait en local, mais pas en prod : le job n'a pas
  accès au bucket privé (§9) et `--enqueue` ignore `--force`. À prévoir avant un tel
  changement.
- `my_heatmap_shares.user_id` a une FK `users.id ON DELETE CASCADE` : supprimer
  le compte tue le lien même si une étape du runbook est oubliée.

### 10.2 Jeton

- `secrets.token_urlsafe(24)` → **192 bits**, jamais l'id utilisateur ni la version.
- Table `my_heatmap_shares(user_id PK, token_sha256, created_at)` : seul le
  **hash** est stocké (une fuite de la base ne donne pas les liens). Le jeton en
  clair n'est montré qu'à la création.
- « Désactiver le partage » = `DELETE` de la ligne → toute URL du jeton répond
  **404 immédiatement** (lookup à chaque requête, pas de cache côté serveur) ;
  « Regénérer » = nouveau jeton, l'ancien meurt.
- Comparaison par hash indexé (temps constant sur l'égalité de hash), rate limit
  sur `/s/*` (slowapi existant, 600/min/IP pour les tuiles, 120/min pour le
  style) contre l'énumération.
- Le jeton n'apparaît dans aucun log applicatif (seul l'id du propriétaire est
  journalisé), les access logs uvicorn sont au niveau WARNING, et
  `sentry_scrub` remplace `/s/<jeton>` par `/s/[token]` dans les événements
  (et masque les variables locales `token` / toute valeur au format d'un
  jeton) ; un filtre de log fait de même sur les loggers `slowapi` (429) et
  `uvicorn.access`.
  Les journaux de requêtes Cloud Run contiennent l'URL (accès limité au projet
  GCP) — comme pour tout lien-capacité.
- **Validité : pas d'expiration automatique** (décision déléguée par Paul,
  2026-11-10). Le lien est fait pour être collé comme calque dans gpx.studio,
  OsmAnd ou Locus : une URL qui expire casse le calque **silencieusement**
  (tuiles vides, aucun message), sans que l'utilisateur sache pourquoi. La
  sécurité repose sur : 192 bits d'entropie, stockage du seul hash, masquage
  des extrémités, exclusion Strava/sans date, révocation immédiate et
  regénération en un clic. L'UI affiche « lien créé le <date> » pour que
  l'utilisateur voie l'âge du lien et décide de le regénérer.
- Le lien n'étant pas stocké, une visite ultérieure affiche « Partage actif —
  lien créé le … » sans l'URL ; « Regénérer le lien » en affiche un nouveau.

### 10.3 Ce qu'expose le lien (compatibilité gpx.studio, OsmAnd, Locus, MapLibre)

gpx.studio n'accepte que des tuiles **raster XYZ** ou un **style JSON
vectoriel** (pas de protocole `pmtiles://`). Le lien expose donc :

- `GET /s/{jeton}/heatmap.pmtiles` — Range, pour les clients MapLibre/pmtiles ;
- `GET /s/{jeton}/{z}/{x}/{y}.pbf` — tuile MVT lue par Range dans le PMTiles
  masqué (une lecture de répertoire mise en cache par version + une Range) ;
- `GET /s/{jeton}/style.json` — style MapLibre dont la source vectorielle pointe
  sur l'URL `{z}/{x}/{y}.pbf` ci-dessus (gpx.studio « vector style JSON ») ;
- `GET /s/{jeton}/{z}/{x}/{y}.png` — **raster XYZ** (gpx.studio overlay, OsmAnd,
  Locus), cyan sur transparent.

**Raster : rendu à la demande plutôt que pyramide par utilisateur.**

| | pyramide pré-rendue par partage | rendu à la demande depuis le PMTiles masqué |
|---|---|---|
| coût build | une pyramide z6–z14 par utilisateur partageant (la pyramide communautaire z6–z14 : ~10 k tuiles, ~70 s) à chaque rebuild | aucun |
| stockage | quelques Mo × partages × 2 versions | aucun |
| coût requête | lecture GCS | 1 Range + rastérisation MVT→PNG (Pillow, quelques dizaines de ms CPU) sur le web 512 Mi |
| zooms | figés au build (les rasters publics par sport : z6–z14) | jusqu'à z18 (sur-zoom de z14) |
| révocation | supprimer N objets | immédiate |

Implémentation : `pmtiles_reader` lit en-tête + répertoires (cache LRU par
objet, versions immuables) puis la tuile par une Range ; `mvt_raster` décode le
MVT (protobuf écrit à la main, sans dépendance) et dessine les lignes avec
Pillow (sur-échantillonnage ×2), tuiles 256 px, z0–z18 (au-delà de z14, rendu
depuis la tuile z14 ancêtre). L'URL absolue du style vient de
`MY_HEATMAP_SHARE_BASE_URL` si défini, sinon `X-Forwarded-Proto` + `Host`.

Le trafic d'un lien partagé est faible et bursty (un utilisateur qui ajoute un
calque) : rendu à la demande, `Cache-Control: public, max-age=300` (un client
garde au pire 5 min une tuile déjà vue après révocation ; aucun CDN devant l'API
aujourd'hui). Si un lien devient populaire, passer à la pyramide est local à ce
endpoint.

### 10.4 Tests (`backend/tests/test_my_heatmap_share.py`, `frontend/lib/__tests__/my-heatmap-share.test.tsx`)

- jeton : ≥ 128 bits d'entropie (longueur/alphabet), unicité sur N créations,
  jamais dérivable de l'id utilisateur ;
- révocation → 404 immédiat sur les 4 URL ; regénération → l'ancien jeton 404 ;
- l'artefact partagé est masqué : aucun point à moins de `TRACE_MASK_METERS` des
  extrémités d'une trace (comme les tests de `trace_privacy`) ;
- l'objet privé n'est **jamais** atteignable par `/s/…` (le chemin n'est construit
  que depuis `shares/`), et `/me/heatmap/…` ne répond pas au jeton ;
- CORS `*` sur `/s/*` uniquement, aucun en-tête CORS sur `/me/heatmap/*` ;
- suppression de compte / RGPD / fusion → `shares/{id}/` vidé et ligne supprimée ;
- sans date et Strava API exclus ; propriétés de tuile = `sport` seul, sans id ;
- lecteur PMTiles / décodeur MVT vérifiés contre les bibliothèques de référence
  (`pmtiles`, `mapbox-vector-tile`, ~17 000 tuiles avec répertoires feuilles)
  au développement ; les tests gardent les valeurs de référence de l'id Hilbert.

## 11. Hors périmètre / suites

- `/me/cells` (couverture z14) reste chargé à part.
- Le cache `display_geojson` reste la source du build ; un changement
  d'algorithme = `backfill_display_geojson --recompute` (qui bumpe `data_rev`
  via le trigger, donc rebuild naturel au prochain affichage).
