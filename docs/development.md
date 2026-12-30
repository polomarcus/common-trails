# Guide de développement

## Stack technique

| Composant | Technologie |
|-----------|-------------|
| Backend | FastAPI + Python 3.13-slim |
| Base de données | PostgreSQL 17 + PostGIS 3.6 |
| Frontend | Next.js 16 + TypeScript + MapLibre GL |
| Tests | pytest (backend) + Vitest (frontend unit) + Playwright (E2E) |
| CI/CD | GitHub Actions + Docker Compose |
| Infra cible | GCP serverless (Cloud Run, Cloud SQL) |

## Ports de développement

| Service | Port |
|---------|------|
| Backend API | 8787 |
| Frontend | 3787 |
| PostgreSQL (host) | 5487 |

## Démarrage local

```bash
make up          # .env optionnel : les valeurs dev viennent de docker-compose.yml
curl http://localhost:8787/healthz
open http://localhost:3787
```

Compte admin auto-créé : `admin@admin` / `admin`

Clone neuf, ou `localhost` qui ne répond pas : voir les pièges 4 et 5 de
[`local-testing.md`](local-testing.md#traps-the-silent-ones-that-cost-hours).

## Lancer les tests

```bash
# Backend (pytest) — exactement ce que lance la CI, en conteneurs jetables
make test
# un fichier, ou toute autre option de pytest :
scripts/test-backend.sh tests/test_routes.py

# Les tests de temps de réponse et de débit, seuls — sur une machine au calme
make test-slow

# Frontend build (static export)
cd frontend && npm install && npm run build

# Frontend unit (Vitest)
cd frontend && npm run test

# E2E Playwright
cd e2e && npx playwright test
```

Les tests marqués `slow` sont ceux qui **chronomètrent** : sur une machine chargée
ils échouent sans que rien ne soit cassé. Ne pas marquer un test « slow » parce
qu'il est long : la CI ne le lancerait plus. Détails : [`local-testing.md`](local-testing.md).

## Principes de développement

### Simplicité et explicabilité

- Algorithmes déterministes et explicables (pas de ML)
- La heatmap et le calcul d'itinéraire ne dépendent d'aucune API externe (données du projet, calcul dans le navigateur). Services externes utilisés, tous facultatifs pour ces deux-là : fonds de carte et revêtement (OpenFreeMap, IGN…), altitude (IGN), recherche de lieu (Photon), nom de lieu (Nominatim, relayé par le backend)

### Intégrité des traces

- Ne JAMAIS altérer une trace GPX importée sans consentement explicite
- Pas d'auto-reroute, pas de simplification, pas de snap
- Les analyses (surface, élévation) sont des compléments, pas des remplacements

### Frontend statique

- `output: 'export'` dans next.config — pas de `next start`
- Servir `out/` avec `python3 frontend/serve.py <out> 3787` : les PMTiles se lisent par morceaux (requêtes HTTP `Range`), que `python3 -m http.server` ne gère pas
- Pas de SSR, pas d'API routes Next.js

### TEST_MODE

En `TEST_MODE=true` (défaut Docker Compose), aucun email, aucune tâche Cloud Tasks et aucun job Cloud Run ne part. Le lien de connexion s'affiche dans les logs du backend, et la connexion par mot de passe (`admin@admin`) n'existe que là. Le nom de lieu (Nominatim) est toujours demandé au vrai service.

## Gotchas fréquents

- PostGIS upgrade nécessite `docker compose down -v` pour supprimer le volume PG
- `next start` ne fonctionne pas avec `output: 'export'`
- FastAPI `RedirectResponse` retourne 307 par défaut (pas 302)
- MapLibre : `attributionControl: true` invalide → utiliser `{}` ou omettre
- Next.js 16 met à jour automatiquement `tsconfig.json` et génère `next-env.d.ts`

## CI / Branches

Voir [`ci.md`](ci.md) et [`CONTRIBUTING.md`](../CONTRIBUTING.md).

- Ne jamais pusher directement sur `main`
- Branches de feature : `feat/<nom>`
- Toujours valider localement avant de pusher (build + tests + E2E)
