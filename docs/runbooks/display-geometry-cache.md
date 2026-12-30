# Runbook — cache de géométrie de « Ma heatmap » (`display_geojson`)

## À quoi ça sert

« Ma heatmap » (`/map`) est dessinée depuis le fichier privé de l'utilisateur
([`../ma-heatmap-fichier-prive.md`](../ma-heatmap-fichier-prive.md)), construit à
partir de ce cache. Tant que le fichier est absent ou périmé, `/map` charge toutes
les traces d'un coup via `GET /me/activities?limit=5000`. En pleine précision, elles
pèseraient des centaines de Mo pour un gros compte.

Chaque activité garde donc, à côté de sa trace d'origine (`geometry_geojson`,
**jamais modifiée**), une version allégée pour l'affichage
(`activities.display_geojson`, migration 0067) :

1. coupure aux trous > 2,5 km (pas de trait droit entre deux segments) ;
2. Douglas-Peucker 2 m, altitude pondérée (5 m de dénivelé ≡ 2 m à plat) ;
3. coordonnées à 5 décimales.

Code : `backend/app/services/display_geometry.py`. Gain mesuré en prod (backfill
du 2026-11-09) : ×7 à ×18 sur le JSON servi, selon la densité des traces.

## Qui le remplit, et quand

| Cas | Ce qui se passe |
|---|---|
| **Nouvel import** (fichier, archive Strava/Garmin) | calculé à l'écriture, `ingest._display_geojson` — rien à faire |
| **Géométrie remplacée** (promotion d'une ancienne sortie de l'API Strava par le même trajet importé en fichier) | recalculé au même endroit |
| **Fusion de comptes** | rien : les lignes changent de propriétaire, pas de géométrie |
| **Changement de sport** | rien : le cache ne dépend que de la géométrie |
| **Activités importées avant le 2026-11-07** (avant #40) | **NULL** → backfill une fois (ci-dessous) |
| **Changement de l'algorithme** (seuils, précision) | backfill avec `--recompute` |

Tant qu'une ligne est NULL, `/me/activities` sert la trace d'origine découpée aux
trous, et la construction du fichier privé refait le calcul à chaque fois : correct,
juste lourd. Rien ne casse, c'est seulement lent.

## Vérifier l'état en prod (lecture seule)

Le job `common-trails-ingest-pending-archives-prod` a l'image et l'accès DB ;
sa commande est `python`, on remplace seulement les arguments
(`--command` n'existe pas sur `jobs execute`) :

```bash
gcloud run jobs execute common-trails-ingest-pending-archives-prod \
  --region=europe-west1 --account=<compte prod> --project=common-trails \
  "--args=^@^-c@import sys,time;sys.stdout.reconfigure(line_buffering=True)
from sqlalchemy import text
from app.db.session import SessionLocal
db=SessionLocal()
print('DISPSTAT', db.execute(text('SELECT count(*), count(*) FILTER (WHERE display_geojson IS NULL) FROM activities WHERE geometry_geojson IS NOT NULL')).one())
time.sleep(10)" --wait
```

Lire la ligne `DISPSTAT` dans les logs de l'exécution (Cloud Logging, filtre
`labels."run.googleapis.com/execution_name"`). Sans le `line_buffering` + le
`sleep` final, une partie de la sortie se perd.

## Lancer le backfill (prod)

```bash
gcloud run jobs execute common-trails-ingest-pending-archives-prod \
  --region=europe-west1 --account=<compte prod> --project=common-trails \
  --args=-m,app.cli.backfill_display_geojson,--pace,0.5 --wait
```

- **Idempotent et reprenable** : seules les lignes NULL sont traitées ; relancer
  après une coupure reprend où ça s'est arrêté.
- **Sans risque pour les traces** : seul `display_geojson` est écrit, avec un
  garde md5 sur `geometry_geojson` (une trace modifiée entre la lecture et
  l'écriture n'est pas écrasée).
- Le backfill complet (environ 8 000 lignes) a pris 9 min.
- `--pace 0.5` laisse respirer la base db-f1-micro entre deux lots de 100.
- Options : `--user-id <uuid>` (un seul compte), `--limit N`, `--recompute`.
- Pas de rebuild PMTiles à faire : la carte publique n'utilise pas ce cache.

Après : les fichiers privés des comptes touchés sont périmés (trigger sur
`display_geojson`) ; chacun se reconstruit à la visite suivante de `/map`, qui passe
par `/me/activities` en attendant (« Chargement de tes traces… » quelques secondes).
