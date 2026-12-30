# CI / CD

Trois workflows GitHub Actions dans `.github/workflows/`.

## `ci.yml` — sur chaque PR vers `main` et chaque push sur `main`

| Job (nom affiché) | Contenu | Requis pour merger |
|---|---|---|
| **Lint** | `ruff check backend` (`astral-sh/ruff-action`) | oui |
| **Backend tests** | `scripts/test-backend.sh`, la même commande qu'en local : PostGIS jetable, 4 processus, une base neuve par fichier de tests, sans les tests `slow` — timeout 15 min | oui |
| **E2E tests (shard 1/2)**, **E2E tests (shard 2/2)** | Backend en compose qui sert le site construit et l'API sur la même adresse (8787), comme en production (`.github/actions/e2e-stack`), avec la fixture `e2e/fixtures/heatmap-display.pmtiles`, puis Playwright (`e2e/`) en 2 shards — timeout 20 min | oui |
| **E2E WebKit (non-blocking)** | Les parcours d'un iPhone (tracer, partager, se connecter, importer, se déconnecter) sous WebKit, `e2e/playwright.webkit.config.ts` | **non** |
| **Frontend unit** | `npx tsc --noEmit` + Vitest (`npm run test`), sans Docker, ~1 min | **non** (pas encore dans la protection de branche) |

Import d'archive complète : un export Strava/Garmin **synthétique** passe
par tout le pipeline dans `Backend tests` (`test_archive_import_e2e.py`) et dans
les shards E2E (`archive-import-synthetic.spec.ts`, qui lance le vrai drain via
`E2E_ARCHIVE_DRAIN_CMD`) — voir [archive-import-testing.md](archive-import-testing.md).

Checks requis par la protection de `main` : `Lint`, `Backend tests`,
`E2E tests (shard 1/2)`, `E2E tests (shard 2/2)`. La branche est en mode
strict (à jour avec `main` avant merge).

### Runners figés sur `ubuntu-24.04`

`ci.yml` et `deploy-gcp.yml` utilisent `runs-on: ubuntu-24.04` ; seul
`release-please.yml` est sur `ubuntu-latest`. `ubuntu-latest` change de version
sans prévenir, et un Playwright trop ancien refuse d'installer son navigateur sur
une version qu'il ne connaît pas : les shards E2E tombent. Le CD est figé aussi
pour qu'un merge ne déploie pas depuis une image de runner non testée. Playwright
1.65 (`e2e/package.json`) connaît Ubuntu 26.04 : y passer se fait dans une PR
dédiée, shards E2E verts.

### Image backend en cache

Les jobs Backend et E2E partagent `.github/actions/backend-image` : l'image est
chargée du cache, et construite seulement quand une dépendance change
(`Dockerfile`, `.dockerignore`, `pyproject.toml`, `uv.lock`) ou une fois par semaine (image de base
à jour). Deux pièges :

- `docker load` ne nourrit pas le cache de BuildKit. Un `compose up --build`
  derrière recompilait tout, tippecanoe compris : 80 s perdues par job. L'image
  est donc enregistrée **avec son nom** et utilisée telle quelle.
- Le code qu'elle contient date du jour de sa mise en cache : toujours la lancer
  avec `./backend` monté sur `/app`.

## `deploy-gcp.yml` — CD en production

Déclenché sur **chaque push sur `main`** (donc chaque PR mergée), sauf s'il ne
touche que `docs/**` ou des `.md`, et en `workflow_dispatch` (paramètre `tag`
optionnel). Concurrence `deploy-prod`, sans annulation d'un déploiement en cours.
Étapes :

1. Job `frontend`, sans accès à GCP : Node 22, `npm ci`, build de l'export
   statique avec `NEXT_PUBLIC_API_URL=""` et
   `NEXT_PUBLIC_HEATMAP_URL=https://chemins-communs.fr/tiles/heatmap-display.pmtiles`,
   transmis au job suivant (artefact).
2. Job `deploy` : export copié dans `backend/static-frontend`, puis connexion à
   GCP **sans clé** (voir ci-dessous).
3. Build + push de l'image `api:<sha>` (linux/amd64) dans Artifact Registry.
4. `DEPLOY_YES=1 bash scripts/deploy-prod.sh <sha>` : services web + worker et
   synchro des 3 jobs (image, mémoire, durée maximale, env, secrets). Pas de terraform.
5. Healthchecks post-déploiement sur `/readyz`, qui vérifie la connexion à la base :
   web `https://chemins-communs.fr/readyz` (200 et un JSON avec `version`), worker
   avec un jeton (200) et sans jeton (**403** attendu : il est privé). Un échec rend
   le CD rouge.

### Connexion à GCP sans clé

Le workflow n'utilise aucune clé de compte de service. Le job `deploy`
échange son jeton GitHub contre un jeton GCP de courte durée (Workload Identity
Federation). GCP n'accepte que **ce dépôt**, **ce fichier de workflow** et la
branche **`main`** : un fork, une PR ou un autre workflow est refusé. Renommer
`deploy-gcp.yml` casse donc le CD tant que la condition n'est pas mise à jour.

Accès et droits sont décrits dans `scripts/setup-github-cd-access.sh` (affiche
les commandes ; `--apply` les exécute, par un propriétaire du projet). Si
`deploy-prod.sh` gère une nouvelle ressource, y ajouter le droit correspondant.

Ne pas lancer de code npm dans le job `deploy`, ni donner `id-token: write` au
job `frontend` (vérifié par `backend/tests/test_deploy_keyless.py`).

Un fork qui déploie son propre projet adapte les identifiants en tête du script
et dans `deploy-gcp.yml`.

Doctrine de déploiement : [`prod-deploy.md`](prod-deploy.md).

## `release-please.yml`

Sur push `main`, `googleapis/release-please-action` maintient une PR de release
(versions + `CHANGELOG.md`) à partir des messages de commit — d'où les
**conventional commits** (`feat:`, `fix:`, `docs:`, `chore:`…). Configuration :
`release-please-config.json`, `.release-please-manifest.json`.

La PR de release demande sa fusion automatique, mais ne se fusionne pas seule : elle
est créée avec le jeton du workflow, donc GitHub fait attendre sa CI (« action
required ») jusqu'à une approbation manuelle. La fusionner déploie la prod.

## Reproduire en local

Voir [`local-testing.md`](local-testing.md) et [`CONTRIBUTING.md`](../CONTRIBUTING.md) :
`ruff check backend/`, `make test`, `cd frontend && npx tsc --noEmit && npm run test`,
puis les specs Playwright concernées.
