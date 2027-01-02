# Interface utilisateur

## Principes

L'interface est **map-first** : la carte est l'élément central, les panneaux sont des compléments.
Le frontend est un export statique Next.js (`output: 'export'`, pas de SSR) ; tout ce qui
dépend de la session (jeton, `is_admin`) est lu **après le montage**, jamais au rendu
(sinon erreur d'hydratation React #418 — voir `frontend/components/map/MapToolbar.tsx`).

L'outil de tracé (« Tracer », ci-dessous) ne suit que des chemins déjà parcourus. L'ancien
routeur WASM sur le réseau OSM a été **retiré** ; son design est dans [`archive/`](archive/).

## Pages

| Page | Route | Description |
|------|-------|-------------|
| Accueil | `/` | Carte hero (heatmap PMTiles statique), connexion par lien magique, liens vers le dépôt, le tracé et le calque |
| Carte | `/map` | Carte publique : heatmap commune, « Ma heatmap » (si connecté), « Tracer », recherche de lieu, fonds de carte, légende, export ODbL |
| Mes itinéraires | `/me/routes` | Les itinéraires enregistrés (connexion demandée) |
| Contribuer | `/strava` | Dépôt des traces (`ContributionDropzone`), aide à l'export (Strava, Garmin, Komoot, autre GPS), rappel d'archive. Pas de connexion à Strava : l'adresse est historique |
| Calque | `/calque` | Tutoriel : ajouter la heatmap comme calque dans gpx.studio / autres outils |
| Méthode | `/methode` | Explication de la méthode et des licences |
| Stats | `/stats` | Tableau de bord personnel (cartes de synthèse, records, répartition par sport). Pas de liste d'activités, donc pas de suppression |
| Vie privée | `/privacy` | Politique de confidentialité |
| Support | `/support` | Contact / soutien |
| Admin | `/admin` | Tableau de bord admin (utilisateurs, fraîcheur de la heatmap) — 403 sans `is_admin` |
| Connexion | `/auth/verify`, `/auth/confirm-email` | Validation du lien magique / confirmation d'email |

Redirections (stubs client) : `/discover`, `/collections`, `/activities` → `/map` ;
`/me/stats` → `/stats` ; `/routes?id=<id>` → `/map?route=<id>`.

## Carte (`/map`)

La carte **n'exige pas de connexion**. Seule la fenêtre d'export ODbL en masse
(`ExportHeatmapModal`) affiche un appel à se connecter pour un visiteur anonyme ; les
fichiers eux-mêmes sont publics ([`privacy-model.md`](privacy-model.md) §6).

### Couches

- **Heatmap commune** — source PMTiles `community-trails`, couches définies dans
  `frontend/lib/community-heatmap-layers.ts` : traits fins (`community-trails-line`
  sur `trails`) et flèches de sens (`community-trails-arrows`). Pas de couche floue :
  la densité `heatmap` sur `heat_points` a été retirée (halo rose qui empâtait la
  carte jusqu'à z13) ; la tuile contient toujours `heat_points`, plus rien ne la
  dessine. Un seul ton, clair = rare → foncé = fréquent (`#f5b3cf` … `#5c0a33`) ;
  largeur et opacité croissent aussi avec la fréquence. Le fond IGN Plan v2 par
  défaut est désaturé pour que la heatmap reste la couleur dominante. Les
  itinéraires publics (`public-routes-line`) n'apparaissent qu'à partir de z10. À partir
  de z11, un clic sur un chemin affiche ses passages (`community-trails-hit`).
- **Ma heatmap** — les traces de l'utilisateur, lues dans son fichier PMTiles privé
  quand il est à jour (`frontend/lib/my-heatmap-file.ts`,
  [`ma-heatmap-fichier-prive.md`](ma-heatmap-fichier-prive.md)), sinon par
  `GET /me/activities` (`backend/app/api/me_activities.py`). Une seule couleur, bleue par
  défaut : `MY_TRACES_COLOR = '#1447e6'` (`frontend/lib/constants.ts`). Un lien de partage
  (extrémités masquées) se crée et se coupe depuis la carte. Largeur, flou et opacité
  suivent des rampes de zoom (`frontend/lib/user-traces-layers.ts`) : traits fins à
  faible zoom. Pour l'affichage seulement, une trace est coupée en `MultiLineString`
  là où deux points consécutifs sont à plus de 2 500 m (pas de traits droits à travers
  la mer) ; la géométrie stockée n'est jamais modifiée.
- Les deux cases « Ma heatmap » / « Heatmap commune » sont indépendantes et
  superposables ; « Ma heatmap » n'apparaît qu'une fois connecté (après montage).
- Autres couches (`frontend/hooks/useLayerToggles.ts`) : pistes DFCI (affichées par
  défaut, à partir de z10), mes cellules, relief ombré, sentiers balisés (rando, vélo, VTT).
- Sept fonds de carte (`frontend/lib/basemap-styles.ts`), IGN Plan v2 par défaut.

### Légende

`frontend/components/map/MapLegend.tsx` : « Popularité » pour la heatmap commune,
« Ma heatmap » pour les traces personnelles, pistes DFCI et sentiers balisés s'ils sont
affichés.

### Tracer (`/map?tracer=1`)

On touche un départ et une arrivée : jusqu'à trois propositions, faites seulement de
chemins déjà parcourus dans le sport choisi. Là où personne n'est passé, une ligne droite en
pointillés. Tout se calcule dans le navigateur, à partir
du réseau de chemins publié avec la heatmap ; sans ce fichier, le bouton « Tracer »
n'apparaît pas.

- Quatre sports : Route, Gravel, VTT, Course à pied. Seuls Gravel et VTT se cochent ensemble.
  La heatmap commune et « Ma heatmap » ne montrent que les sports cochés ; une sortie off-road
  sans précision reste visible avec Gravel comme avec VTT. Le tracé, lui, suit les mêmes
  chemins pour les deux : le réseau ne les distingue pas.
- Sur grand écran, les réglages sont dans une carte à gauche, et l'itinéraire (distance, montée,
  descente, profil, sol, enregistrer, GPX) dans une barre en bas. Sur téléphone et écran bas, une
  seule feuille ; le profil et le sol sont sous « Détails ».
- Déplacer, ajouter ou retirer un point ne redessine que les environs. Annuler, rétablir et
  effacer sont des icônes en haut ; boucler, aller-retour et inverser, des boutons. Tant que plusieurs façons d'y aller sont proposées, « Faire une boucle »
  est juste dessous. Après la première étape, dans le même sport, le retour prend une variante
  non choisie (`otherWaysBack`, sans nouvelle recherche, distance totale affichée d'avance) ;
  sinon, celui que la recherche trouve, et le bouton ne dit pas de distance.
- Dénivelé et profil (IGN), type de sol (OpenStreetMap), GPX et aide à l'envoi vers une
  montre ou un GPS : **sans compte**.
- Fermer, enregistrer, partager et le GPX restent toujours à l'écran : seul le milieu du
  panneau défile. Sur téléphone et petit ordinateur, le reste est sous « Détails ».
- Enregistrer demande un compte ; l'itinéraire est privé. Le brouillon reste dans le
  navigateur, effacé à la déconnexion.
- `?tracer=<id>` rouvre un itinéraire enregistré ; celui de quelqu'un d'autre s'ouvre en copie.

### Mes itinéraires (`/me/routes`) et partage

Une carte par itinéraire (`frontend/components/RouteCard.tsx`) : voir, modifier, partager,
GPX, renommer, dupliquer, supprimer (restaurable 30 jours). Deux états : privé, ou visible
par lien. Le lien ouvre `/map?route=<id>` avec `SharedRouteCard` (GPX, gpx.studio, adapter),
sans compte ; le propriétaire de l'itinéraire y trouve aussi « Partager ». Il montre le
tracé **en entier**, départ et arrivée compris : le panneau de partage le dit.

Règles de l'éditeur, réseau de chemins, API : skill
[`itineraires`](../.claude/skills/itineraires/SKILL.md).

## Import et connexion

- **Connexion par lien magique** (email). Limites : 3 demandes par email et 20 par IP
  par fenêtre de 15 min (429 au-delà). Le paramètre `?redirect=` est respecté après
  connexion s'il pointe vers un chemin interne sûr (`frontend/lib/safe-redirect.ts`).
- **Dépôt unique** (`ContributionDropzone`, page `/strava`) : fichiers GPX/FIT/TCX, archive
  d'export `.zip` (pré-contrôle de taille 2 Go, `MAX_ARCHIVE_BYTES` dans
  `frontend/lib/strava-archive-upload.ts`) ou dossier d'export déjà décompressé. Le sport
  est lu dans les fichiers ; le choisir est **facultatif**, et ne sert qu'aux fichiers qui
  ne le précisent pas (sans choix, ils sont ignorés). « Route » choisi une fois pour une
  archive ou plusieurs fichiers ne vaut pas confirmation : les sorties dont le fichier ne dit
  pas « route » restent à vérifier, et la carte propose de les reclasser
  (`DefaultSportNotice`) ; le récap le dit avant l'envoi. Le texte de consentement est affiché,
  sans case à cocher : déposer vaut accord. Un avertissement `beforeunload` protège un
  envoi en cours.
- **GPX déposé sur la carte** : aperçu avec profil, puis import ; là, le sport est obligatoire.
- **Emails** : lien de connexion, récap d'import, et trois rappels (archive demandée, premier
  dépôt, ré-export annuel) qui portent un lien de désabonnement (`/email/unsubscribe`).
- Le lien « Admin » n'est affiché qu'aux comptes `is_admin` (lu sur `/auth/me`).
- Bandeau bêta refermable en pied de page (`BetaBanner`, variable CSS `--beta-banner-h`).

## Design tokens

- Couleur principale : `#1a4731` (vert foncé)
- Couleur secondaire : `#2d6a4f` (vert moyen)
- DFCI : rouge `#cc0000` + blanc
- Heatmap commune : rampe rose clair → prune (`#f5b3cf` → `#5c0a33`)
- Ma heatmap : bleu `#1447e6`
- Itinéraire (en cours de tracé, ou ouvert sur la carte) : jaune `#ffd60a` à bord foncé
  `#1f2937` (`ROUTE_COLOR`, `frontend/lib/constants.ts`), loin des deux heatmaps
