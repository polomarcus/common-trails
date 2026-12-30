# Vision

## Cartographier ensemble, pédaler librement

Chemins Communs est une plateforme open source de cartographie multi-sport (route, gravel, VTT, off-road, running) construite sur des principes de communs numériques.

## Pourquoi ce projet existe

La plupart des outils de routage (Strava, Komoot, etc.) sont propriétaires. Ils collectent d'énormes quantités de données d'usage des sentiers mais ne partagent pas les connaissances qui en résultent.

Chemins Communs construit une **heatmap communautaire ouverte** : les traces consenties alimentent une carte de popularité publiée sous ODbL, que chacun peut exporter vers l'outil de routage de son choix (gpx.studio, BRouter, GraphHopper…). On peut aussi tracer son itinéraire sur la carte : l'outil ne propose que des chemins déjà empruntés par quelqu'un dans le même sport, et tire une ligne droite, signalée comme telle, là où personne n'est passé. Ce n'est pas un moteur de routage généraliste : il ne connaît que ce que la communauté a parcouru.

Le blog de Thierry Crouzet, [tcrouzet.com](https://tcrouzet.com/), guide les choix du développeur : lire la carte là où les gens passent vraiment, tracer soi-même, et ne jamais modifier une trace d'origine.

## Principes fondateurs

### La cartographie est un bien commun

Les chemins que nous pédalons appartiennent à tous. Les données collectives que nous générons doivent rester libres et ouvertes.

### Vos traces vous appartiennent

Vos activités et vos itinéraires sont privés. Rien n'est récupéré à votre place : seuls les fichiers que vous déposez vous-même alimentent la heatmap communautaire, départ et arrivée masqués. Déposer vaut accord.

### Plus on est nombreux, plus c'est fiable

La heatmap repose sur la loi des grands nombres : chaque trace partagée renforce le signal des chemins réellement pratiqués, y compris les « lignes de désir » absentes d'OSM.

### La transparence est non négociable

Les algorithmes, les données communes et les règles de confidentialité sont publics et auditables. Le code source est sous licence AGPL-3.0, les données communautaires sous ODbL 1.0 (avec une licence commerciale en parallèle, voir le [README](../README.md#-licence)).

## Ce que nous refusons

- Scraping de services tiers ou usage d'APIs privées
- Reproduction ou import de heatmaps propriétaires (Strava, Komoot, etc.)
- Partage de données personnelles sans consentement explicite
- Classements opaques ou résultats sponsorisés

## Différence avec les outils existants

Les heatmaps des grandes plateformes sont propriétaires et payantes. Chemins Communs publie la sienne en données ouvertes, à partir de traces dont les contributeurs ont explicitement autorisé le partage, et la rend réutilisable comme calque ou export dans n'importe quel outil.
