# Changelog

## [0.64.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.63.0...frontend-v0.64.0) (2027-01-02)


### Features

* **accueil:** dire qu'on peut tracer, enregistrer et partager un parcours ([#167](https://github.com/polomarcus/common-trails/issues/167)) ([5619cf1](https://github.com/polomarcus/common-trails/commit/5619cf1843e366c04ee6e1d879b07cbf2b7871c2))
* **activities:** corriger le sport d'une sortie après import ([#43](https://github.com/polomarcus/common-trails/issues/43)) ([c628ad7](https://github.com/polomarcus/common-trails/commit/c628ad796612d03abf35c566ef5f0d322454c9f3))
* **calque:** calque lisible dans gpx.studio et VisuGPX (traits fins, tous zooms, calque vélo, tuto refait) ([#142](https://github.com/polomarcus/common-trails/issues/142)) ([b54e361](https://github.com/polomarcus/common-trails/commit/b54e3616df0c925ad9a80bc7d605d95dbf092e86))
* **carte:** le calque gpx.studio accessible depuis la carte, sans compte ([#146](https://github.com/polomarcus/common-trails/issues/146)) ([8929d5b](https://github.com/polomarcus/common-trails/commit/8929d5b9f189016aac62ac243df0be5652a9d2a8))
* **carte:** les chiffres d'un chemin au clic, libellés clairs, bas de carte dégagé ([#145](https://github.com/polomarcus/common-trails/issues/145)) ([f61e10a](https://github.com/polomarcus/common-trails/commit/f61e10a4f5e6cc743764b8ed39a1fd98f737dee4))
* **heatmap:** lisibilité aux zooms région et rue ([#62](https://github.com/polomarcus/common-trails/issues/62)) ([82ad5b7](https://github.com/polomarcus/common-trails/commit/82ad5b7b782695e3e56e92abe1868ca03b6338c3))
* **heatmap:** traits fins et dégradé clair → foncé, sans halo flou ([#86](https://github.com/polomarcus/common-trails/issues/86)) ([0b9196c](https://github.com/polomarcus/common-trails/commit/0b9196ce03f43d7e002616f6b40bb8a05b39b424))
* **heatmap:** tuiles servies par le service web sur chemins-communs.fr/tiles (sans load balancer) ([#130](https://github.com/polomarcus/common-trails/issues/130)) ([cc4a9c3](https://github.com/polomarcus/common-trails/commit/cc4a9c35121582c43875f4822763a85ee6b122ca))
* **home:** hero dit ce qu'est la heatmap — communautaire, pour tracer de vrais parcours ([#15](https://github.com/polomarcus/common-trails/issues/15)) ([5071d2c](https://github.com/polomarcus/common-trails/commit/5071d2c237ed9ea45ef48720b730d7254a46dfd6))
* **import:** envoi d'archive reprenable (session GCS resumable, chunks 16 Mio) ([#35](https://github.com/polomarcus/common-trails/issues/35)) ([abce601](https://github.com/polomarcus/common-trails/commit/abce601113dfb7940c6430611c796fc7eb17f8a5))
* **import:** fichiers TCX, dossier déjà dézippé, sport facultatif ([#148](https://github.com/polomarcus/common-trails/issues/148)) ([663c283](https://github.com/polomarcus/common-trails/commit/663c28313054beabcf23df3d48189aa1e68b9d52))
* **import:** le chemin rapide d'abord — quelques sorties récentes, par plateforme ([#141](https://github.com/polomarcus/common-trails/issues/141)) ([02d5188](https://github.com/polomarcus/common-trails/commit/02d518840eb020e6dfd9a4b03b5c9a9e032cdf5f))
* **itineraires:** tracer un itinéraire en suivant les chemins déjà parcourus ([#157](https://github.com/polomarcus/common-trails/issues/157)) ([fa3632f](https://github.com/polomarcus/common-trails/commit/fa3632fcdfd859bf5450b7d189973b21e6f3914e))
* **map:** 'Utiliser la heatmap pour tracer' in the account menu ([#25](https://github.com/polomarcus/common-trails/issues/25)) ([71656a2](https://github.com/polomarcus/common-trails/commit/71656a2321e6ac47f056639e8fca328931af2e6e))
* **map:** « Ma heatmap » en fichier PMTiles privé par utilisateur (derrière flag) ([#51](https://github.com/polomarcus/common-trails/issues/51)) ([fe8600a](https://github.com/polomarcus/common-trails/commit/fe8600ab6a3642493271640e29d9db2bc3523eb0))
* **map:** « Ma heatmap » vs « Heatmap commune » — mes sorties en cyan, superposables ([#30](https://github.com/polomarcus/common-trails/issues/30)) ([d5c5a4d](https://github.com/polomarcus/common-trails/commit/d5c5a4d42021d4c67b8f7d63238fa21d74c01d0d))
* **map:** partager « Ma heatmap » par lien à jeton (opt-in, révocable) ([#53](https://github.com/polomarcus/common-trails/issues/53)) ([ab56606](https://github.com/polomarcus/common-trails/commit/ab566068504fb7a474bc3cae1fb01358a888abee))
* **map:** réglages d'apparence dans « Calques » ([#65](https://github.com/polomarcus/common-trails/issues/65)) ([324c4de](https://github.com/polomarcus/common-trails/commit/324c4deeda3ac57a65abaa37874c323c171583b3))
* **map:** sentiers balisés (GR, GT, VTT) masquables sans déplier « Plus de calques » ([#57](https://github.com/polomarcus/common-trails/issues/57)) ([e91763a](https://github.com/polomarcus/common-trails/commit/e91763ad6170ffdd6052f6e6fbaf97c2013bf101))
* **map:** télécharger sa propre heatmap en GeoJSON ([#66](https://github.com/polomarcus/common-trails/issues/66)) ([0c10c6b](https://github.com/polomarcus/common-trails/commit/0c10c6b6fd44c2f22090631ef43d05fb97384e3d))
* **partage:** partager son itinéraire depuis sa fiche sur la carte ([#174](https://github.com/polomarcus/common-trails/issues/174)) ([1fef48d](https://github.com/polomarcus/common-trails/commit/1fef48db777e44336fcae1e9aa3d9432a7d58534))
* **relances:** rappel d'archive, compte sans dépôt, désabonnement, délais corrigés ([#149](https://github.com/polomarcus/common-trails/issues/149)) ([68cdaa6](https://github.com/polomarcus/common-trails/commit/68cdaa6282d3c923ee64031f4542fd4f908350cc))
* **site:** lien vers le compte Instagram du projet ([#171](https://github.com/polomarcus/common-trails/issues/171)) ([701d4d8](https://github.com/polomarcus/common-trails/commit/701d4d8b9a419b0fec9bcd9ecd665bfb529dd1a3))
* **sport:** classe « Off-road » les sorties vélo génériques qui roulent surtout hors goudron ([#88](https://github.com/polomarcus/common-trails/issues/88)) ([d646325](https://github.com/polomarcus/common-trails/commit/d6463254d6ac97fd1ecb1cf35f9e11f05b9294c5))
* **sport:** signaler les sorties classées « Route » par défaut et les reclasser en lot ([#79](https://github.com/polomarcus/common-trails/issues/79)) ([020b076](https://github.com/polomarcus/common-trails/commit/020b07621971900524eb22963a23dd56372ca6e5))
* **traceur:** « Faire une boucle » en un clic, sous les variantes ([#179](https://github.com/polomarcus/common-trails/issues/179)) ([cb78405](https://github.com/polomarcus/common-trails/commit/cb78405bdb6f8c9b19207ad1046f85f7c85ad4f1))
* **traceur:** Gravel et VTT séparés, et les heatmaps suivent le sport ([#177](https://github.com/polomarcus/common-trails/issues/177)) ([bf39aeb](https://github.com/polomarcus/common-trails/commit/bf39aebab02524035069abbec632db4c67d35734))
* **traceur:** interface inspirée de gpx.studio ([#180](https://github.com/polomarcus/common-trails/issues/180)) ([bce76d8](https://github.com/polomarcus/common-trails/commit/bce76d804284c73bded0ef7a5761f1c8b032c709))


### Bug Fixes

* **accueil:** heatmap de fond plus légère (traits plus fins et plus transparents que sur /map) ([#68](https://github.com/polomarcus/common-trails/issues/68)) ([5ff00f3](https://github.com/polomarcus/common-trails/commit/5ff00f3224e7262f1692094554a9f4712dbdec02))
* **auth:** « Se connecter » mène au champ email ; confirmation seule une fois le lien envoyé ([#63](https://github.com/polomarcus/common-trails/issues/63)) ([2ff76d7](https://github.com/polomarcus/common-trails/commit/2ff76d73262652c93c5c4b9018839bad6e77276b))
* défauts mineurs relevés par les audits ([#166](https://github.com/polomarcus/common-trails/issues/166)) ([555c13e](https://github.com/polomarcus/common-trails/commit/555c13ec2c919de6792dd88640963278a41902f6))
* durcissement de l'authentification, des imports et de la surface web ([#111](https://github.com/polomarcus/common-trails/issues/111)) ([7cc0b2a](https://github.com/polomarcus/common-trails/commit/7cc0b2aaeaf0151d8b0734be3557959ed1ad57f2))
* **frontend:** P0 audit — géoloc auto, HEAD/404, heatmap indisponible, modale export ([#38](https://github.com/polomarcus/common-trails/issues/38)) ([92e349e](https://github.com/polomarcus/common-trails/commit/92e349ed5d67814a9c730dbbba0652bf0682f391))
* **heatmap:** comptes locaux au point survolé et popularité par contributeur ([#87](https://github.com/polomarcus/common-trails/issues/87)) ([1c8097d](https://github.com/polomarcus/common-trails/commit/1c8097d7d1b0836be476144fa85e6d8f497fdc8d))
* **heatmap:** l'export et l'email annoncent les calques raster par sport ([#131](https://github.com/polomarcus/common-trails/issues/131)) ([9ac9a9c](https://github.com/polomarcus/common-trails/commit/9ac9a9c30a24976605db8c2c480c81309818489f))
* **heatmap:** les lignes nettes s'affichent partout où la tuile a de la donnée (le plancher z9 cachait tout un réseau) ([#28](https://github.com/polomarcus/common-trails/issues/28)) ([d5543b3](https://github.com/polomarcus/common-trails/commit/d5543b3f7329ccc4c019fb5b0c915c23912f2453))
* **heatmap:** les traces sans date ne sont plus publiques ([#47](https://github.com/polomarcus/common-trails/issues/47)) ([3cb015e](https://github.com/polomarcus/common-trails/commit/3cb015e2d58d6b7affd734f1fd6740ddbf25a63c))
* **import:** « Route » choisi pour un lot laisse les sorties à vérifier ([#175](https://github.com/polomarcus/common-trails/issues/175)) ([7ee8d40](https://github.com/polomarcus/common-trails/commit/7ee8d400da434a6801eb025d50d5dc3c1fd23bab))
* **import:** ignorer les itinéraires routes/ d'un export Strava + email de début d'import ([#45](https://github.com/polomarcus/common-trails/issues/45)) ([1f08742](https://github.com/polomarcus/common-trails/commit/1f08742a5d2cb54d02ca00d50cd1e98f447bd9ca))
* **import:** les étapes d'export Strava et Garmin suivent leurs aides officielles ([#173](https://github.com/polomarcus/common-trails/issues/173)) ([c4da4bd](https://github.com/polomarcus/common-trails/commit/c4da4bd9cf233e0883c975e8ab8ec5da6c32f39f))
* **import:** sport des traces importées — sub_sport FIT, CSV prioritaire, plus aucun sport par défaut ([#42](https://github.com/polomarcus/common-trails/issues/42)) ([3a059d3](https://github.com/polomarcus/common-trails/commit/3a059d3c3e874f9e04717e2b60dd05064096e06f))
* **import:** un GPX déposé sur la carte est envoyé tel quel, avec ses dates ([#155](https://github.com/polomarcus/common-trails/issues/155)) ([0c4c20f](https://github.com/polomarcus/common-trails/commit/0c4c20f6af3eb3e2e92db1ea06b1acfd7775c270))
* **ma-heatmap:** la trace supprimée ne reste plus dans l'ancien fichier privé ([#170](https://github.com/polomarcus/common-trails/issues/170)) ([c656774](https://github.com/polomarcus/common-trails/commit/c656774466265e7b140e600c3433e4497d064342))
* **map:** « Mes traces » lisibles à faible zoom et sans traits droits à travers la mer ([#31](https://github.com/polomarcus/common-trails/issues/31)) ([5e823b0](https://github.com/polomarcus/common-trails/commit/5e823b03441b956df907ab16b7814db628543ebf))
* **map:** /map entièrement blanche quand le devicePixelRatio est fractionnaire (+ déblocage CI) ([#27](https://github.com/polomarcus/common-trails/issues/27)) ([ccb41df](https://github.com/polomarcus/common-trails/commit/ccb41df08cbd49e184e9041efaa0e2112df41d95))
* **map:** fermer une sortie ne fait plus planter /map ([#54](https://github.com/polomarcus/common-trails/issues/54)) ([7ceb9a4](https://github.com/polomarcus/common-trails/commit/7ceb9a4921f0da25baed971c45d84f96a289c600))
* **map:** masque les pistes DFCI sous le zoom 10 ([#48](https://github.com/polomarcus/common-trails/issues/48)) ([d44419e](https://github.com/polomarcus/common-trails/commit/d44419ebb66d8184e7a446ce4cb5a56dfbfa3ce4))
* **map:** n'enregistre plus le service worker tile-cache-sw.js supprimé ([#59](https://github.com/polomarcus/common-trails/issues/59)) ([7c4951e](https://github.com/polomarcus/common-trails/commit/7c4951e33135891f9600d9c63e5d5f5f2b2a1d9b))
* **nav:** « Mon compte » mène à la carte, plus à la page d'import ([#60](https://github.com/polomarcus/common-trails/issues/60)) ([3f48698](https://github.com/polomarcus/common-trails/commit/3f48698def792c17296b9798031b1e58bac365d3))
* **onboarding:** lève les frictions du premier import (sport requis, 2 Go, magic link, état vide, mobile) ([#33](https://github.com/polomarcus/common-trails/issues/33)) ([17ecdc1](https://github.com/polomarcus/common-trails/commit/17ecdc19a816ed416099101ca4962f6d437873df))
* **parcours connecté:** arrivée sur la carte, zone habituelle, « Ma heatmap » lisible, retour du lien secret ([#64](https://github.com/polomarcus/common-trails/issues/64)) ([a10cf69](https://github.com/polomarcus/common-trails/commit/a10cf694a02bfa811fc1b543b720ca593ceb6fe6))
* **partage:** textes exacts, raisons d'ignorés, export lisible depuis un autre site ([#140](https://github.com/polomarcus/common-trails/issues/140)) ([adfbf4c](https://github.com/polomarcus/common-trails/commit/adfbf4c28d758bce3efbee55a4c476aa0d7e6509))
* **partage:** un lien d'itinéraire ouvre l'itinéraire, avec GPX et gpx.studio ([#147](https://github.com/polomarcus/common-trails/issues/147)) ([7603a2a](https://github.com/polomarcus/common-trails/commit/7603a2a4e14bb25ab87d37e461a36382bd1d4e5d))
* **privacy:** masque radial des extrémités + exclusion des FIT virtuels/indoor ([#36](https://github.com/polomarcus/common-trails/issues/36)) ([b8380fc](https://github.com/polomarcus/common-trails/commit/b8380fcbb778b56ebe25115889b099d381e427be))
* **tracer:** le bon chemin pour le bon vélo, et des détours annoncés ([#163](https://github.com/polomarcus/common-trails/issues/163)) ([ede4ce5](https://github.com/polomarcus/common-trails/commit/ede4ce558b445cad25838fb67ce02644e28156f0))
* **traceur:** enregistrer, partager et fermer restent toujours à l'écran ([#176](https://github.com/polomarcus/common-trails/issues/176)) ([500b55f](https://github.com/polomarcus/common-trails/commit/500b55fee0cb15f4c8a5954df44ca25775df76d0))
* **traceur:** l'itinéraire passe en jaune à bord foncé ([#178](https://github.com/polomarcus/common-trails/issues/178)) ([5558ce8](https://github.com/polomarcus/common-trails/commit/5558ce82c9777d1e213962b1115bb06df036a8fe))
* **ux:** lot de corrections issues de l'analyse du site ([#70](https://github.com/polomarcus/common-trails/issues/70)) ([11690c4](https://github.com/polomarcus/common-trails/commit/11690c47c6364bef42c720a0c546397b6308fb1c))
* **vie-privee:** dire ce que les autres voient vraiment de tes activités ([#164](https://github.com/polomarcus/common-trails/issues/164)) ([77b6ed9](https://github.com/polomarcus/common-trails/commit/77b6ed9a21e76b00899ef9ace9ce1b6dafe34dd4))
* **vie-privee:** Sentry ne reçoit plus ni email ni position, la page dit qui reçoit quoi ([#159](https://github.com/polomarcus/common-trails/issues/159)) ([a6ae55b](https://github.com/polomarcus/common-trails/commit/a6ae55b1315fb5fba38e87f3ab36e4e8efef3340))
* **vie-privee:** supprimer une trace depuis la carte, et montrer à quoi on consent ([#162](https://github.com/polomarcus/common-trails/issues/162)) ([91c3634](https://github.com/polomarcus/common-trails/commit/91c3634296d29f2760e82dab92e493d5122ef3e4))


### Miscellaneous

* **deps:** Bump the frontend-minor-patch group across 1 directory with 6 updates ([#158](https://github.com/polomarcus/common-trails/issues/158)) ([ebc9d20](https://github.com/polomarcus/common-trails/commit/ebc9d205e57c0b2d0006083342be80561c7dc1aa))
* **deps:** dépendances verrouillées, à jour, et mises à jour automatiques avec délai ([#93](https://github.com/polomarcus/common-trails/issues/93)) ([cb8e6c6](https://github.com/polomarcus/common-trails/commit/cb8e6c6b36293be15eacf6d9bc5215365dcd0b2d))
* **deps:** lot de mises à jour Dependabot (actions, backend, front, e2e) ([#110](https://github.com/polomarcus/common-trails/issues/110)) ([b7e5d74](https://github.com/polomarcus/common-trails/commit/b7e5d74153e975761296dd5d7217f139badc0ed8))
* **deps:** React 19 (react, react-dom et leurs types ensemble) ([#112](https://github.com/polomarcus/common-trails/issues/112)) ([bcd10cc](https://github.com/polomarcus/common-trails/commit/bcd10cc1df6731fab805ac31f9f5ccb2f24fe04b))
* **pipeline:** retire les anciennes routes, le saut inutile vers le worker et les sondes mortes — tranche C ([#82](https://github.com/polomarcus/common-trails/issues/82)) ([95f4088](https://github.com/polomarcus/common-trails/commit/95f40881e5f29737a81975ad3849e22d5745846a))
* **pipeline:** retire les modules, jobs et outils sans appelant — tranche B ([#81](https://github.com/polomarcus/common-trails/issues/81)) ([65c6421](https://github.com/polomarcus/common-trails/commit/65c6421af1bdb0621269d64e811250155a7d08f3))
* **strava:** retire la connexion Strava en direct — 1/3, interface ([#73](https://github.com/polomarcus/common-trails/issues/73)) ([e78797d](https://github.com/polomarcus/common-trails/commit/e78797d7a81919afe6ff2d792066cd9914858486))
* **strava:** retire la connexion Strava en direct — 2/3, backend ([#75](https://github.com/polomarcus/common-trails/issues/75)) ([c41dad9](https://github.com/polomarcus/common-trails/commit/c41dad901d3fa70339daa9eee4e00cd52841a7b4))
* **strava:** retire la connexion Strava en direct — 3/3 (a), le code n'utilise plus les tables ([#77](https://github.com/polomarcus/common-trails/issues/77)) ([4878c68](https://github.com/polomarcus/common-trails/commit/4878c685d77bc3d1d7b081483d820de2ed536f59))
* **textes:** tutoiement partout ([#76](https://github.com/polomarcus/common-trails/issues/76)) ([d6fc6e2](https://github.com/polomarcus/common-trails/commit/d6fc6e2e4bc175a503217f17c5191df033eb0751))

## [0.63.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.62.0...frontend-v0.63.0) (2026-09-05)


### Features

* **calque:** per-sport export only — drop the all-sports "Tous" raster ([#14](https://github.com/polomarcus/common-trails/issues/14)) ([df82cad](https://github.com/polomarcus/common-trails/commit/df82cadee6e73b0bfa2fcfe0419d7530f3a35607))
* **calque:** per-sport raster overlays for gpx.studio + discoverability ([#11](https://github.com/polomarcus/common-trails/issues/11)) ([b15573b](https://github.com/polomarcus/common-trails/commit/b15573b07c17c28ffa3d4c00770a237eee02a117))
* **export:** surface heatmap export on home + main menu, fix calque URL ([#12](https://github.com/polomarcus/common-trails/issues/12)) ([9c29797](https://github.com/polomarcus/common-trails/commit/9c29797c52346512a0b3ff747316b996e14db469))


### Bug Fixes

* **ingest:** Garmin nested-zip archives + larger GPX cap + surfaced upload errors ([#4](https://github.com/polomarcus/common-trails/issues/4)) ([9b1fcf0](https://github.com/polomarcus/common-trails/commit/9b1fcf00aab0fb465eb89e7e07852d50cc9a4602))
* **map:** apply the sport chip filter on /map (it did nothing before) ([#10](https://github.com/polomarcus/common-trails/issues/10)) ([555c70f](https://github.com/polomarcus/common-trails/commit/555c70f5f632d216c88f16bdc5479ed8326f8266))
* **map:** React [#418](https://github.com/polomarcus/common-trails/issues/418) hydration crash for logged-in visitors (+ honest k_anonymity pointer) ([#6](https://github.com/polomarcus/common-trails/issues/6)) ([2eec3cc](https://github.com/polomarcus/common-trails/commit/2eec3cc87c3fbc43f278fbfd0e7ce9c62299414d))


### Miscellaneous

* remove orphan tile-cache SW + add archive-import cost-optimization analysis ([#5](https://github.com/polomarcus/common-trails/issues/5)) ([c7d3be9](https://github.com/polomarcus/common-trails/commit/c7d3be9b94c97f6fa9058c40d8ec0a3d7f0d5001))

## [0.62.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.61.0...frontend-v0.62.0) (2026-08-10)


### Features

* **heatmap:** serve community heatmap from first-party tiles.chemins-communs.fr ([#629](https://github.com/polomarcus/common-trails/issues/629)) ([09287d9](https://github.com/polomarcus/common-trails/commit/09287d9663d761722cc13438ed0a0437b92abd40))

## [0.61.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.60.0...frontend-v0.61.0) (2026-08-10)


### Features

* **heatmap:** gate direction arrows on strong directional dominance ([#627](https://github.com/polomarcus/common-trails/issues/627)) ([7e6b86f](https://github.com/polomarcus/common-trails/commit/7e6b86f7b674021b87d52d5cdfc1de472ce1a49e))


### Bug Fixes

* **frontend:** drop false "anonymised" copy + orphan-page redirect stubs ([#625](https://github.com/polomarcus/common-trails/issues/625)) ([ded53c2](https://github.com/polomarcus/common-trails/commit/ded53c28bc8aebac7d9dc037790b57bec813d6a8))


### Miscellaneous

* release 0.7.165 ([#624](https://github.com/polomarcus/common-trails/issues/624)) ([5f400e7](https://github.com/polomarcus/common-trails/commit/5f400e76c209518c4d661fef5cd606aab06936ce))

## [0.60.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.59.2...frontend-v0.60.0) (2026-08-09)


### Features

* **heatmap:** arrows point the DOMINANT direction + encode dominance strength ([#618](https://github.com/polomarcus/common-trails/issues/618)) ([7098a9a](https://github.com/polomarcus/common-trails/commit/7098a9a4bc77f3204471f7d0e9715043d33febd5))


### Bug Fixes

* **strava:** signup gate at top for logged-out + drop redundant Garmin one-liner ([#617](https://github.com/polomarcus/common-trails/issues/617)) ([7aab608](https://github.com/polomarcus/common-trails/commit/7aab608175c6738afbcef7ae2f3608767cd485c9))

## [0.59.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.59.1...frontend-v0.59.2) (2026-08-09)


### Bug Fixes

* **frontend:** resolve heatmap via freshness pointer + fail-loud on unset env URLs ([#615](https://github.com/polomarcus/common-trails/issues/615)) ([2517f30](https://github.com/polomarcus/common-trails/commit/2517f30015b534e8755490cf4cc63fe7c35c80e2))

## [0.59.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.59.0...frontend-v0.59.1) (2026-08-09)


### Bug Fixes

* **cache:** revalidate the HTML entry (fixes stale-bundle "no heatmap") + /strava polish ([#612](https://github.com/polomarcus/common-trails/issues/612)) ([16eecdd](https://github.com/polomarcus/common-trails/commit/16eecdd3499d7c776c7ce67238ba29769f4641de))

## [0.59.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.58.0...frontend-v0.59.0) (2026-08-08)


### Features

* **onboarding:** clarify home signup+import funnel + Strava/Garmin parity on /strava ([#610](https://github.com/polomarcus/common-trails/issues/610)) ([36ba640](https://github.com/polomarcus/common-trails/commit/36ba6407d36a27fdf8fcfa29d33073ef15578467))

## [0.58.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.57.0...frontend-v0.58.0) (2026-08-08)


### Features

* **stats:** rewrite /stats as a clean post-pivot personal dashboard + restore nav ([#608](https://github.com/polomarcus/common-trails/issues/608)) ([a64f047](https://github.com/polomarcus/common-trails/commit/a64f047b362d32819bf6b96e9de632b543c4f827))

## [0.57.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.56.2...frontend-v0.57.0) (2026-08-08)


### Features

* **strava+nav:** show contribution status on /strava; orphan the broken /stats ([#606](https://github.com/polomarcus/common-trails/issues/606)) ([f00b7d5](https://github.com/polomarcus/common-trails/commit/f00b7d5d840051c3eab4a2491a35f196846f6547))

## [0.56.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.56.1...frontend-v0.56.2) (2026-08-07)


### Bug Fixes

* **index:** post-pivot home copy + 3-step narrative + km-stat & DFCI payload fixes ([#603](https://github.com/polomarcus/common-trails/issues/603)) ([7a39f30](https://github.com/polomarcus/common-trails/commit/7a39f307fef163725ea6c03a24c359ddd0f281bf))

## [0.56.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.56.0...frontend-v0.56.1) (2026-08-07)


### Bug Fixes

* **home:** remove decommissioned-routing card + show lines (not dots) at default zoom ([#601](https://github.com/polomarcus/common-trails/issues/601)) ([417d114](https://github.com/polomarcus/common-trails/commit/417d1142f08ffb95ee2728ddc2412b5142f6c683))

## [0.56.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.55.0...frontend-v0.56.0) (2026-08-07)


### Features

* **home:** surface the gpx.studio/VisuGPX calque on the public index ([#597](https://github.com/polomarcus/common-trails/issues/597)) ([4bf3de2](https://github.com/polomarcus/common-trails/commit/4bf3de25440abe14fda6de1cce7fa4b5e70de59c))

## [0.55.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.54.1...frontend-v0.55.0) (2026-08-07)


### Features

* **contribute:** Garmin-export help link in the dropzone ([#592](https://github.com/polomarcus/common-trails/issues/592)) ([8eda40d](https://github.com/polomarcus/common-trails/commit/8eda40de52985cafd2ffe604c5d280a551e1dc00))

## [0.54.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.54.0...frontend-v0.54.1) (2026-08-07)


### Bug Fixes

* **map:** the in-map GPX-preview import now shows feedback (was a silent no-op) ([#583](https://github.com/polomarcus/common-trails/issues/583)) ([46f796e](https://github.com/polomarcus/common-trails/commit/46f796ef7e13c8184a1772270926329c37d61cf5))

## [0.54.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.53.0...frontend-v0.54.0) (2026-08-07)


### Features

* **contribute:** drop the consent GATE — implicit consent, no friction ([#581](https://github.com/polomarcus/common-trails/issues/581)) ([92ddc02](https://github.com/polomarcus/common-trails/commit/92ddc029451289ea4d11d6d25b296176b5a4a527))

## [0.53.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.52.0...frontend-v0.53.0) (2026-08-07)


### Features

* **contribute:** pre-check the ODbL consent by default (remove the upload friction) ([#579](https://github.com/polomarcus/common-trails/issues/579)) ([d2b4863](https://github.com/polomarcus/common-trails/commit/d2b4863d16e0e468bf2c19053c1ecdad280ccfb0))

## [0.52.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.51.2...frontend-v0.52.0) (2026-08-06)


### Features

* **export:** "use as a calque in gpx.studio / VisuGPX" section in the export modal ([#576](https://github.com/polomarcus/common-trails/issues/576)) ([40d6689](https://github.com/polomarcus/common-trails/commit/40d6689766a3fa99445e4c8986c3afde70d6bbfb))


### Bug Fixes

* MVP audit batch 1 — 4 HIGH findings (FIT pollution, raster ordering, Cloud Tasks project, banner) ([#577](https://github.com/polomarcus/common-trails/issues/577)) ([224080c](https://github.com/polomarcus/common-trails/commit/224080c5ddafa3d0b42bcd5d34e655253148f26b))

## [0.51.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.51.1...frontend-v0.51.2) (2026-08-06)


### Bug Fixes

* **compliance:** /gpx/upload also requires consent to publish to the community layer ([#571](https://github.com/polomarcus/common-trails/issues/571)) ([23ee39e](https://github.com/polomarcus/common-trails/commit/23ee39e5d1804479dad62739ac338008691ed5b7))
* **e2e:** un-stale shard-2 specs after raster-heatmap + nav redesign; fix real hero heatmap regression ([#566](https://github.com/polomarcus/common-trails/issues/566)) ([25d838c](https://github.com/polomarcus/common-trails/commit/25d838c61e609097ca84a26da562b0afe4d6abd9))
* **imports:** loose GPX/FIT upload now triggers the PMTiles rebuild so a contribution appears on the map ([#567](https://github.com/polomarcus/common-trails/issues/567)) ([8a8e68c](https://github.com/polomarcus/common-trails/commit/8a8e68c68fc889ecd548ce5e000bd247a75e4dfd))
* **map:** raster heatmap-opacity set at runtime was an invalid maplibre expr (route-dim never applied) ([#569](https://github.com/polomarcus/common-trails/issues/569)) ([8e09c2c](https://github.com/polomarcus/common-trails/commit/8e09c2c9c7aad9f8d5d9bb59b32ab8410585676a))

## [0.51.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.51.0...frontend-v0.51.1) (2026-08-06)


### Bug Fixes

* **heatmap:** de-blob raster at street zoom — decay intensity + cap radius + fade opacity ([#563](https://github.com/polomarcus/common-trails/issues/563)) ([e6a03c3](https://github.com/polomarcus/common-trails/commit/e6a03c3d833cce5d01be22dbd53cd7f7a5db481d))

## [0.51.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.50.0...frontend-v0.51.0) (2026-08-06)


### Features

* **heatmap:** raster-style density heatmap (Strava look) — fixes the diffuse vector-line pâté ([#560](https://github.com/polomarcus/common-trails/issues/560)) ([3561823](https://github.com/polomarcus/common-trails/commit/3561823db9f885969df36d9f302ed9b026c9fbcc))

## [0.50.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.49.2...frontend-v0.50.0) (2026-08-06)


### Features

* **heatmap:** per-direction pass counts for the mtb/gravel tooltip ([#557](https://github.com/polomarcus/common-trails/issues/557)) ([31e2373](https://github.com/polomarcus/common-trails/commit/31e2373b6f408c4d0f0689247a7da2597195870a))

## [0.49.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.49.1...frontend-v0.49.2) (2026-08-05)


### Bug Fixes

* **heatmap:** tame the orange "pâté" — thinner lines + capped opacity ([#555](https://github.com/polomarcus/common-trails/issues/555)) ([da3159c](https://github.com/polomarcus/common-trails/commit/da3159cbfedf48b0e3c600395b585e64d64538db))

## [0.49.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.49.0...frontend-v0.49.1) (2026-08-05)


### Bug Fixes

* **map:** community heatmap rendered NOTHING in prod — pmtiles source loaded the SPA HTML ([#546](https://github.com/polomarcus/common-trails/issues/546)) ([048640d](https://github.com/polomarcus/common-trails/commit/048640dae0e9632bd11af1b0732fc30631a4a01f))

## [0.49.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.48.1...frontend-v0.49.0) (2026-08-05)


### Features

* **heatmap:** directional one-way score + MTB/gravel arrow layer ([#541](https://github.com/polomarcus/common-trails/issues/541)) ([ba897ee](https://github.com/polomarcus/common-trails/commit/ba897ee18a926e740cb02b425b73ad7844b56666))

## [0.48.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.48.0...frontend-v0.48.1) (2026-08-04)


### Miscellaneous

* **i18n:** drop dead route-editor keys after the WASM editor removal ([#518](https://github.com/polomarcus/common-trails/issues/518)/[#519](https://github.com/polomarcus/common-trails/issues/519)) ([#526](https://github.com/polomarcus/common-trails/issues/526)) ([704ae4b](https://github.com/polomarcus/common-trails/commit/704ae4b8079591c67d20b83426fb792ba5dd25be))

## [0.48.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.47.1...frontend-v0.48.0) (2026-08-04)


### Features

* **admin:** archives (contributions) observability card — GET /admin/archives + /admin pills+table ([#490](https://github.com/polomarcus/common-trails/issues/490)) ([344aeb9](https://github.com/polomarcus/common-trails/commit/344aeb99b2eadc5e01ecc8c2c0005dba693eb7f0))
* **admin:** heatmap monitoring dashboard — freshness panel + evolution chart ([#447](https://github.com/polomarcus/common-trails/issues/447)) ([5cf6ac3](https://github.com/polomarcus/common-trails/commit/5cf6ac32624965b0c4790034bef01a8b53dbccc9))
* **admin:** per-user observability dashboard (users table) ([#443](https://github.com/polomarcus/common-trails/issues/443)) ([2d6f2fe](https://github.com/polomarcus/common-trails/commit/2d6f2fe83b22b5da2792501c795dbf8cbe6c7675))
* **auth:** passwordless email magic-link login + Resend (Phase 1) ([#476](https://github.com/polomarcus/common-trails/issues/476)) ([dd50ebe](https://github.com/polomarcus/common-trails/commit/dd50ebef15ff02e954fc6504e8a9bbf213458166))
* **auth:** unify Strava-connect and email-login accounts ([#477](https://github.com/polomarcus/common-trails/issues/477)) ([1b276b8](https://github.com/polomarcus/common-trails/commit/1b276b8daabbe6066a52ec00cfdc45bd47fadb44))
* **contribute:** ergonomic, guided Strava-archive contribution journey ([#464](https://github.com/polomarcus/common-trails/issues/464)) ([76bc5e8](https://github.com/polomarcus/common-trails/commit/76bc5e8a1e42dcf5d8738036194063746e6aa25b))
* **cutover:** public community map, members-only EXPORT ([#509](https://github.com/polomarcus/common-trails/issues/509)) ([27675bf](https://github.com/polomarcus/common-trails/commit/27675bf73cd885992434448bef22d902604ea841))
* **export:** GPX 1.1 export of the community heatmap — VisuGPX-compatible ([#436](https://github.com/polomarcus/common-trails/issues/436)) ([275ea95](https://github.com/polomarcus/common-trails/commit/275ea952cfc8d52d1b7b8378976ec5d541e56489))
* **export:** Phase 1 — PMTiles download + GCS storage ([#395](https://github.com/polomarcus/common-trails/issues/395)) ([93ef26d](https://github.com/polomarcus/common-trails/commit/93ef26d5a4b715aeb7488b066bcc728ca3bc3e6a))
* **export:** Phase 2 — MBTiles + GeoJSON download ([#396](https://github.com/polomarcus/common-trails/issues/396)) ([fb131f7](https://github.com/polomarcus/common-trails/commit/fb131f76333010866b1bfc962f8439afb930a2e6))
* **export:** Phase 2.5 — MBTiles raster for Alpine Quest ([#399](https://github.com/polomarcus/common-trails/issues/399)) ([7511205](https://github.com/polomarcus/common-trails/commit/7511205b61b82e22e91824b8a35e6bde07474745))
* **export:** Phase 3 — async &gt; 50km, KML, versioning ([#400](https://github.com/polomarcus/common-trails/issues/400)) ([de48777](https://github.com/polomarcus/common-trails/commit/de4877783c473a416b0c84c8b1f3d0cc81594e2e))
* **gdpr:** DELETE /me/activities/{id} — per-activity deletion incl. community heat contributions ([#498](https://github.com/polomarcus/common-trails/issues/498)) ([d22ce5c](https://github.com/polomarcus/common-trails/commit/d22ce5c573bf0418cbc9651c7412d08511877cbf))
* **gpx:** infer sport from Strava activities.csv + skip out-of-scope ([#339](https://github.com/polomarcus/common-trails/issues/339)) ([2d4b8eb](https://github.com/polomarcus/common-trails/commit/2d4b8ebbd62096239552bb2d513d1b33993bb684))
* **home:** ONE canonical import place = /strava (remove inline upload forms) ([#487](https://github.com/polomarcus/common-trails/issues/487)) ([511b6d2](https://github.com/polomarcus/common-trails/commit/511b6d2bd319c51ad0e4cb7b23e5242e4a045acc))
* **home:** pivot-first messaging (community heatmap) + fix flagship stats source ([#465](https://github.com/polomarcus/common-trails/issues/465)) ([ef55495](https://github.com/polomarcus/common-trails/commit/ef554953b9f597384a52d37b44846fbb56bb65e8))
* **home:** wire real community stats from build-time stats.json ([#446](https://github.com/polomarcus/common-trails/issues/446)) ([5c3702d](https://github.com/polomarcus/common-trails/commit/5c3702d01001ef5b4a9e018ac533d01039828fcd))
* **imports:** finish unified contribution dropzone — one canonical import place ([#484](https://github.com/polomarcus/common-trails/issues/484)) ([f2b16fe](https://github.com/polomarcus/common-trails/commit/f2b16fe828060e7190169068f0669c376c93531a))
* **imports:** signed-URL direct-to-GCS upload for large Strava archives ([#455](https://github.com/polomarcus/common-trails/issues/455)) ([6a97a18](https://github.com/polomarcus/common-trails/commit/6a97a186d82e30805ba8cfb488109e62d2e20741))
* **ingest:** consented Strava-archive community-contribution import ([#451](https://github.com/polomarcus/common-trails/issues/451)) ([d4b41ce](https://github.com/polomarcus/common-trails/commit/d4b41ce55eafdce1276b920db5494f1ad3fddb2f))
* **nav:** disable the /discover page (frozen social/discovery) ([#475](https://github.com/polomarcus/common-trails/issues/475)) ([fd83c13](https://github.com/polomarcus/common-trails/commit/fd83c13b01f41e188538c11ee09bbeacbb811a73))
* **notifications:** "your ride is on the map" toast on new Strava sync ([#449](https://github.com/polomarcus/common-trails/issues/449)) ([bc2b411](https://github.com/polomarcus/common-trails/commit/bc2b41110d2475dfd82495b7163ce6f32f3be3fa))
* **notifications:** post-login notifications for long-running imports ([#309](https://github.com/polomarcus/common-trails/issues/309)) ([d4b1c2d](https://github.com/polomarcus/common-trails/commit/d4b1c2d41fffa6863f1c5bd6799a35d8cecb074f))
* **routing:** 1.30× cost penalty for critical-connector edges (PR [#381](https://github.com/polomarcus/common-trails/issues/381) S2-C) ([#384](https://github.com/polomarcus/common-trails/issues/384)) ([1d78dae](https://github.com/polomarcus/common-trails/commit/1d78dae6f6c5584d320556f67eb51c76b9c635f7))
* **routing:** shard-first re-architecture + OSM-in-the-shard (restore the motto) ([#417](https://github.com/polomarcus/common-trails/issues/417)) ([75fee35](https://github.com/polomarcus/common-trails/commit/75fee350e08e976d72be8e1acfa2c20e67f9d2b0))
* **strava-archive:** mission 'why upload a file' explainer copy ([#454](https://github.com/polomarcus/common-trails/issues/454)) ([6b85b33](https://github.com/polomarcus/common-trails/commit/6b85b338d1150f5b48095a7fec49733306670e52))
* **strava:** accurate activity count via /athlete/activities pagination ([#306](https://github.com/polomarcus/common-trails/issues/306)) ([0c9e719](https://github.com/polomarcus/common-trails/commit/0c9e7193565ab504c9aa088fb98f014581794181))
* **strava:** cancel personal Strava view UI — /strava becomes a single-job contribution page ([#480](https://github.com/polomarcus/common-trails/issues/480)) ([5f1cf77](https://github.com/polomarcus/common-trails/commit/5f1cf77cac1370d82a7afd955cde63d4e37c1b69))
* **strava:** coherent two-flow /strava — contribute (upload) primary, connect (personal) secondary ([#463](https://github.com/polomarcus/common-trails/issues/463)) ([3b6763a](https://github.com/polomarcus/common-trails/commit/3b6763a3ba2002bb13eda303831accaf39883b55))
* **strava:** link 'ton export Strava' to the on-page how-to + 'en 3 minutes' ([#481](https://github.com/polomarcus/common-trails/issues/481)) ([1480e86](https://github.com/polomarcus/common-trails/commit/1480e86f117d4dc6ab03bbf10a20dbd844756ac8))
* **strava:** logged-out visitors SEE the contribution journey, not a login wall ([#469](https://github.com/polomarcus/common-trails/issues/469)) ([6fc7e94](https://github.com/polomarcus/common-trails/commit/6fc7e9499a5f803bcd4b48a6f5ceedf9a6f08d41))
* **strava:** production-access readiness — official Connect button, /support page, brand-guideline fixes ([#350](https://github.com/polomarcus/common-trails/issues/350)) ([63d21e3](https://github.com/polomarcus/common-trails/commit/63d21e3530afb58a94c6b1cd85485d4ab0dc4de3))
* **strava:** render photo thumbnails on activity detail panel ([#307](https://github.com/polomarcus/common-trails/issues/307)) ([105d3ba](https://github.com/polomarcus/common-trails/commit/105d3bab79ec3c73c0bf7977cf82477d4d50b825))
* **strava:** visible jokes during import + ETA on Découverte phase ([#336](https://github.com/polomarcus/common-trails/issues/336)) ([c8426f8](https://github.com/polomarcus/common-trails/commit/c8426f8c8147b8570067d1e4ff11b1cf31b90536))
* **ux:** split the contribution hero into two labeled intent blocks ([#492](https://github.com/polomarcus/common-trails/issues/492)) ([cc8b1d2](https://github.com/polomarcus/common-trails/commit/cc8b1d21b0a630041d5b16c6e99bee303428bc0d))


### Bug Fixes

* **archive:** drain robustness — ingestible-only zip caps + stale-processing recovery + admin requeue ([#495](https://github.com/polomarcus/common-trails/issues/495)) ([da38863](https://github.com/polomarcus/common-trails/commit/da388635a6b957f1aaa17f65398b0f4317646738))
* **audit:** close all code-level 🔴 from the full codebase audit ([#427](https://github.com/polomarcus/common-trails/issues/427)) ([0691f6f](https://github.com/polomarcus/common-trails/commit/0691f6f70f7e62b1d32f8228e7e9ded5b5b7e689))
* **consent:** make the ODbL consent checkbox a prominent upload gate ([#514](https://github.com/polomarcus/common-trails/issues/514)) ([1b4d061](https://github.com/polomarcus/common-trails/commit/1b4d061ba964afb98f3ed44ce0caf9bfed9db57e))
* **consent:** record ODbL consent on the loose GPX/FIT path + source-neutral wording (audit gap [#7](https://github.com/polomarcus/common-trails/issues/7)) ([#499](https://github.com/polomarcus/common-trails/issues/499)) ([c621572](https://github.com/polomarcus/common-trails/commit/c6215729243eec676781b764ae1acf5a2c790c4c))
* **editor:** logged-out save shows draft+login prompt instead of dead-end error ([#438](https://github.com/polomarcus/common-trails/issues/438)) ([c8d1b41](https://github.com/polomarcus/common-trails/commit/c8d1b41bc58c3bceace0849651f54e33d687f645))
* **heatmap:** tame the glow so density reads as a gradient, not an orange blob ([#515](https://github.com/polomarcus/common-trails/issues/515)) ([b13e4fb](https://github.com/polomarcus/common-trails/commit/b13e4fb66498ed6a65251feebed1527bdf121d1d))
* **home:** hero heatmap renders static PMTiles lines — kill the purple fog + live-MVT DB load ([#493](https://github.com/polomarcus/common-trails/issues/493)) ([aa1a60a](https://github.com/polomarcus/common-trails/commit/aa1a60a841131556afbbab50e2d556a8a98729ae))
* **home:** logged-in arrival on / stays on the pivot showcase (no auto-redirect to /map) ([#470](https://github.com/polomarcus/common-trails/issues/470)) ([6b2d3a0](https://github.com/polomarcus/common-trails/commit/6b2d3a0e7d221b6fad795c5ba1a8a87b16a6661a))
* **home:** real GitHub repo link + heatmap-first meta description ([#497](https://github.com/polomarcus/common-trails/issues/497)) ([21c79de](https://github.com/polomarcus/common-trails/commit/21c79de60fcea45f83858ceca666cad36d532042))
* **i18n:** consolidate the MAP surface through t() — no more FR/EN mix ([#471](https://github.com/polomarcus/common-trails/issues/471)) ([521c356](https://github.com/polomarcus/common-trails/commit/521c356c6f98193ae880a80db7db70a4d6761ca8))
* **i18n:** honest Strava-connect copy (PERSONAL) + clearer Explorer toggle ([#474](https://github.com/polomarcus/common-trails/issues/474)) ([3e5949f](https://github.com/polomarcus/common-trails/commit/3e5949f09908a8f23f4ff23596a8e3cf390be741))
* **i18n:** route hardcoded FR literals through t() — coherent single-locale site ([#452](https://github.com/polomarcus/common-trails/issues/452)) ([8625744](https://github.com/polomarcus/common-trails/commit/86257448a19a66dbe6dfc2af5f26087dffc5bf15))
* **i18n:** route Strava import wizard strings through i18n (no more FR/EN mix) ([#440](https://github.com/polomarcus/common-trails/issues/440)) ([7790367](https://github.com/polomarcus/common-trails/commit/7790367f0e3c12f30bb40bd6e82f5db692c359fd))
* **i18n:** translate hardcoded French strings in the Strava import flow ([#388](https://github.com/polomarcus/common-trails/issues/388)) ([5ccfa1d](https://github.com/polomarcus/common-trails/commit/5ccfa1d2f6c48d8656e3de1ca3301a236563f0a0))
* **ingest:** unified sport classifier across all intakes + folder upload UX ([#431](https://github.com/polomarcus/common-trails/issues/431)) ([14b183c](https://github.com/polomarcus/common-trails/commit/14b183ca556dcd8f98dd7cbed842d3073deee27e))
* **map-import:** in-flight progress message is grey + has a spinner ([#327](https://github.com/polomarcus/common-trails/issues/327)) ([30d8e77](https://github.com/polomarcus/common-trails/commit/30d8e77ab0fb2b18e4fdecd5ead39fdfd0cd1a7f))
* **map-import:** real progress + actionable error messages ([#323](https://github.com/polomarcus/common-trails/issues/323)) ([6cb97d2](https://github.com/polomarcus/common-trails/commit/6cb97d291fa1842ad47ad7f419d140727348fdc4))
* **map:** clicking the map while proposals pending recovers + places waypoint ([#401](https://github.com/polomarcus/common-trails/issues/401)) ([751cdc8](https://github.com/polomarcus/common-trails/commit/751cdc8c0ae097779d1dfca2793d4a35934518f5))
* **map:** consolidate import/upload entry points + accurate K-anonymity copy ([#461](https://github.com/polomarcus/common-trails/issues/461)) ([59de08d](https://github.com/polomarcus/common-trails/commit/59de08d32dad9569cf52afde5a07221b549eea34))
* **map:** hydration mismatch on /map for returning users (React [#418](https://github.com/polomarcus/common-trails/issues/418)) ([#310](https://github.com/polomarcus/common-trails/issues/310)) ([ab54b16](https://github.com/polomarcus/common-trails/commit/ab54b16221f52d90197e218ca477c19639aa5cc4))
* **map:** rename ambiguous '⬇️ Fond'/'Basemap' export button → 'Exporter'/'Export' ([#472](https://github.com/polomarcus/common-trails/issues/472)) ([c111fab](https://github.com/polomarcus/common-trails/commit/c111fabe1019641c0086538e9a5240073b5c5916))
* **notifications:** PERSONAL-only "ride synced" toast copy (post-pivot) ([#467](https://github.com/polomarcus/common-trails/issues/467)) ([5dad75c](https://github.com/polomarcus/common-trails/commit/5dad75c40e8b115fe07b28ea4f1be3cb22ecd10f))
* release DB pool between batches, paginate stats fetches, pause polling when tab hidden ([#311](https://github.com/polomarcus/common-trails/issues/311)) ([ea8fb11](https://github.com/polomarcus/common-trails/commit/ea8fb11029adac9c35c64a21e86a1e582d490500))
* **route-editor:** line-drag deviates the route, doesn't annotate it ([#370](https://github.com/polomarcus/common-trails/issues/370)) ([c97774a](https://github.com/polomarcus/common-trails/commit/c97774a90da9b33c00988a142353564e24292382))
* **route-editor:** line-drag off-by-one — waypoint inserts at segIdx, not segIdx+1 ([#366](https://github.com/polomarcus/common-trails/issues/366)) ([a48f04d](https://github.com/polomarcus/common-trails/commit/a48f04de5d7555ac71204d9bd8a08ace93f79150))
* **routing-client:** recovery loads wrong Worker script — every post-fallback session was permanently degraded ([b8de2c8](https://github.com/polomarcus/common-trails/commit/b8de2c84fc8ce0d436380b03c1809730ad926cf0))
* **routing:** couche propre — chain-and-chunk heat + node weld, trails segmentés, pass_count, shards PACA/Corse, garde substrat ([#437](https://github.com/polomarcus/common-trails/issues/437)) ([58a2df6](https://github.com/polomarcus/common-trails/commit/58a2df6e73e027c52471185be321e75251062a34))
* **routing:** drag-edit U-turn de-spur — corrected detection, opt-in, display-only ([#405](https://github.com/polomarcus/common-trails/issues/405)) ([8139767](https://github.com/polomarcus/common-trails/commit/813976791cdd88c839ab73f282acda736bc37ff7))
* **routing:** gravel/mtb route on dense heat-only local area, not 200km shard ([#413](https://github.com/polomarcus/common-trails/issues/413)) ([f795fbc](https://github.com/polomarcus/common-trails/commit/f795fbcad77f4c067f0823600152a232caa08e0b))
* **routing:** off-road follow-ups from [#402](https://github.com/polomarcus/common-trails/issues/402) review (bbox tracking + explicit skip_osm) ([#404](https://github.com/polomarcus/common-trails/issues/404)) ([3662de7](https://github.com/polomarcus/common-trails/commit/3662de74e8a350e971743bc5d2697b57759b2296))
* **routing:** off-road loads bounded full-OSM area, no Lez straight-line ([#402](https://github.com/polomarcus/common-trails/issues/402)) ([3db6ff9](https://github.com/polomarcus/common-trails/commit/3db6ff95b00d0a4a7cd76dd051fac9988266f69b))
* **routing:** paved-skeleton connectors fix gravel/mtb shard fragmentation ([#429](https://github.com/polomarcus/common-trails/issues/429)) ([15db85c](https://github.com/polomarcus/common-trails/commit/15db85c1f94a681757a440b3d9f76a7d7f3a613e))
* **strava:** hydration mismatch on /strava (React [#418](https://github.com/polomarcus/common-trails/issues/418)) ([#316](https://github.com/polomarcus/common-trails/issues/316)) ([bacac55](https://github.com/polomarcus/common-trails/commit/bacac556b970932c494c66ea12554d2926137c56))
* **strava:** observability + perf — Sentry, SQL agg, Cloud Tasks heat, preview cache, failed phase surface ([#334](https://github.com/polomarcus/common-trails/issues/334)) ([b6a3e3e](https://github.com/polomarcus/common-trails/commit/b6a3e3e86933bd931b6b306487d2a789a7868914))
* **strava:** trim verbose /strava copy — collapse the why, drop the duplicated tagline ([#478](https://github.com/polomarcus/common-trails/issues/478)) ([fdb98de](https://github.com/polomarcus/common-trails/commit/fdb98defb358d78ebe4e984d2cc85297638ba7ef))
* **strava:** zombie job cleanup + queue UI + admin cancel ([#338](https://github.com/polomarcus/common-trails/issues/338)) ([fdfb3f5](https://github.com/polomarcus/common-trails/commit/fdfb3f55636ebd58ef4408a5617d5740ccde992d))
* **ui:** beta banner no longer overlaps route-editor + proposal sheets ([#365](https://github.com/polomarcus/common-trails/issues/365)) ([46fcb8d](https://github.com/polomarcus/common-trails/commit/46fcb8dd32bfacffd60f224b67255f07db37ca00))
* **ui:** declutter the top bar — fewer top-level links + one map control ([#473](https://github.com/polomarcus/common-trails/issues/473)) ([238e1cd](https://github.com/polomarcus/common-trails/commit/238e1cda4e9369b179ee09664b60832d5b6d4644))
* **ui:** GPX drop zone only reacts to OS file drags, not internal page drags ([#367](https://github.com/polomarcus/common-trails/issues/367)) ([cb6392d](https://github.com/polomarcus/common-trails/commit/cb6392d46b09747e0e2e69c6ee987d95865a7a4a))


### Miscellaneous

* decommission the in-app WASM routing / route editor ([#518](https://github.com/polomarcus/common-trails/issues/518)) ([134737d](https://github.com/polomarcus/common-trails/commit/134737d5f849e7161d47223dd47daa3496ef6f67))
* delete broken-at-scale backend GET /routing endpoint ([#372](https://github.com/polomarcus/common-trails/issues/372)) ([be83318](https://github.com/polomarcus/common-trails/commit/be83318fda1fda7fcd561b97044affe52c020945))
* **frontend:** ship sourcemaps to prod for debuggable React errors ([#326](https://github.com/polomarcus/common-trails/issues/326)) ([4c9ecd7](https://github.com/polomarcus/common-trails/commit/4c9ecd7d28712f2f852fc2d9f9a4ec43fd53db5f))
* project-wide audit - bug fixes + doc drift cleanup ([#312](https://github.com/polomarcus/common-trails/issues/312)) ([9551933](https://github.com/polomarcus/common-trails/commit/955193342b5912ef4a108205b8af6e0bf0722266))
* **wasm-router:** rebuild .fgraph shards w/ road sport + post-Valhalla heat_edges ([#392](https://github.com/polomarcus/common-trails/issues/392)) ([1b304d3](https://github.com/polomarcus/common-trails/commit/1b304d358648dac77398fb6e0ad7a427e0b078ce))

## [0.47.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.47.0...frontend-v0.47.1) (2026-05-17)


### Bug Fixes

* **strava:** loading state on Connecter Strava button ([#303](https://github.com/polomarcus/common-trails/issues/303)) ([133c6df](https://github.com/polomarcus/common-trails/commit/133c6df0a80fb787f30d92c81a7c158bfaaa0932))
* **strava:** reassure user during import bootstrap ([#304](https://github.com/polomarcus/common-trails/issues/304)) ([5456053](https://github.com/polomarcus/common-trails/commit/54560535fc3282fa721ed2aebb937697e6c64d54))

## [0.47.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.46.0...frontend-v0.47.0) (2026-05-16)


### Features

* **prod-followups:** 4 bundled fixes — ORM drift / recompute Job / rebuild guard / admin job feed ([#289](https://github.com/polomarcus/common-trails/issues/289)) ([c34d239](https://github.com/polomarcus/common-trails/commit/c34d239cc2759af86440488fde563bc4a0079678))

## [0.46.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.45.0...frontend-v0.46.0) (2026-05-16)


### Features

* **admin:** beta-time visibility — engagement, providers, heatmap quality, recent feeds ([#288](https://github.com/polomarcus/common-trails/issues/288)) ([362c4bb](https://github.com/polomarcus/common-trails/commit/362c4bb499ce8b709fc3ec2344147775f1102def))

## [0.45.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.44.0...frontend-v0.45.0) (2026-05-16)


### Features

* **map:** fork-UX polish + drop deprecated upstream-PR endpoints ([#279](https://github.com/polomarcus/common-trails/issues/279)) ([c247cd4](https://github.com/polomarcus/common-trails/commit/c247cd4b78c8da89dc90d1596041c7b549ec37aa))


### Miscellaneous

* **i18n:** translate 20+ user-visible FR strings in /discover and /stats ([#272](https://github.com/polomarcus/common-trails/issues/272)) ([7f19a35](https://github.com/polomarcus/common-trails/commit/7f19a3539a3372537e47993f223abc142b09eeb5))

## [0.44.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.43.0...frontend-v0.44.0) (2026-05-16)


### Features

* **beta:** 4 deferred audit items + group_edges_osm progress logging ([#269](https://github.com/polomarcus/common-trails/issues/269)) ([00bd001](https://github.com/polomarcus/common-trails/commit/00bd0016e3ca3f6975336a63e9e80e9d03efb73f))

## [0.43.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.42.1...frontend-v0.43.0) (2026-05-15)


### Features

* **route-actions:** i18n the 4 main action buttons + morning handoff doc ([#268](https://github.com/polomarcus/common-trails/issues/268)) ([6b2a9e8](https://github.com/polomarcus/common-trails/commit/6b2a9e822e6913a18e301803cf7da4842cf35ba1))
* **seo:** PNG og-card + per-page OG overrides + dynamic sitemap ([#265](https://github.com/polomarcus/common-trails/issues/265)) ([b687ec7](https://github.com/polomarcus/common-trails/commit/b687ec7822da588592d803f7b9671d7f1891dc88))


### Bug Fixes

* **beta:** 5 P0 fixes from friends-beta audit ([#266](https://github.com/polomarcus/common-trails/issues/266)) ([0fb528e](https://github.com/polomarcus/common-trails/commit/0fb528ec0d9dc4b5b72199380ac33d0555a5dfeb))

## [0.42.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.42.0...frontend-v0.42.1) (2026-05-15)


### Bug Fixes

* **stats:** drop hardcoded "51 000 / 48 000" + relabel contributors ([#258](https://github.com/polomarcus/common-trails/issues/258)) ([4a59ae6](https://github.com/polomarcus/common-trails/commit/4a59ae6d6e1f3b59d138abbcedaa6d6e32e79700))

## [0.42.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.41.0...frontend-v0.42.0) (2026-05-15)


### Features

* **trails:** GR/GRP/GT/PR/EV from local PBF + kill runtime Overpass in prod ([#230](https://github.com/polomarcus/common-trails/issues/230)) ([f0b29a0](https://github.com/polomarcus/common-trails/commit/f0b29a0b0125576f1fd4985a9b3b0218b1d57bf6))


### Bug Fixes

* **home:** real stats + tightened SEO copy ([#256](https://github.com/polomarcus/common-trails/issues/256)) ([fd97aee](https://github.com/polomarcus/common-trails/commit/fd97aeed68e6aa9ab9f1faa5143d26401fc555d8))


### Miscellaneous

* deep agent docs + cascade cap + drift test + dedup test + beta gate ([#229](https://github.com/polomarcus/common-trails/issues/229)) ([7116bfc](https://github.com/polomarcus/common-trails/commit/7116bfcb99f4d51c61cd8d494e7ddcb9006a0b4f))
* post-friends-test polish — i18n, e2e, mobile audit ([#231](https://github.com/polomarcus/common-trails/issues/231)) ([9da2dc8](https://github.com/polomarcus/common-trails/commit/9da2dc856039e0b9f8ae4409598256c379172754))

## [0.41.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.40.5...frontend-v0.41.0) (2026-05-03)


### Features

* **heatmap+prod:** Komoot quality + Valhalla map-matching + event-driven artefact refresh ([d269d6b](https://github.com/polomarcus/common-trails/commit/d269d6b247b036d802c872fc25483cb8db54972a))

## [0.40.5](https://github.com/polomarcus/common-trails/compare/frontend-v0.40.4...frontend-v0.40.5) (2026-05-02)


### Bug Fixes

* pending bugs (regional.pb 500, heatmap spaghetti, proposal diversity) + routing audit ([9050836](https://github.com/polomarcus/common-trails/commit/9050836d804ce74e952d3791fb2cdb351f311218))
* pending bugs (regional.pb, spaghetti, proposal diversity) + routing audit + drop TS routing fallback ([60ba9f9](https://github.com/polomarcus/common-trails/commit/60ba9f9c24506a95d0e65170d3c6c0a03bbeafbd))
* spaghetti at live endpoints, offroad partition, drift guard, audit closure ([b4cdf32](https://github.com/polomarcus/common-trails/commit/b4cdf32e9a3e3f6601ed94f42addc19857dc8066))


### Miscellaneous

* untrack wasm-router/target/ and frontend/tsconfig.tsbuildinfo ([c755604](https://github.com/polomarcus/common-trails/commit/c755604f46ad92f7a559a4a9ccc9d0deae512d57))

## [0.40.4](https://github.com/polomarcus/common-trails/compare/frontend-v0.40.3...frontend-v0.40.4) (2026-05-01)


### Bug Fixes

* **routing:** EXTENDED_SNAP_M 3km → 10km (drag-modify straight lines) ([f644eab](https://github.com/polomarcus/common-trails/commit/f644eab43b36794163ec8e5479d8baec32dba9ea))
* **routing:** EXTENDED_SNAP_M 3km→10km + regression guard ([b53ff8e](https://github.com/polomarcus/common-trails/commit/b53ff8ea683a62647db91b9553390c48abc79b13))

## [0.40.3](https://github.com/polomarcus/common-trails/compare/frontend-v0.40.2...frontend-v0.40.3) (2026-05-01)


### Bug Fixes

* **routing:** passive heartbeat — don't fall back when Worker is busy ([3f81f67](https://github.com/polomarcus/common-trails/commit/3f81f6735bceffb642e4cf434e812a0b9652fae3))
* **routing:** passive heartbeat — fixes 'Worker unresponsive' cascade ([f52c0b4](https://github.com/polomarcus/common-trails/commit/f52c0b453fb7ebff2ba778b798539f12414e67f1))

## [0.40.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.40.1...frontend-v0.40.2) (2026-05-01)


### Bug Fixes

* **routing:** rename routeCoords → clientRoute (drag-modify broken) ([c96d6d8](https://github.com/polomarcus/common-trails/commit/c96d6d86af21abd1e6211d706359c24d7ac11d44))
* **routing:** wasmRouter.routeCoords → clientRoute (broke drag-modify) ([c08853f](https://github.com/polomarcus/common-trails/commit/c08853ffba038507be1241fb155bab1582a44945))

## [0.40.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.40.0...frontend-v0.40.1) (2026-05-01)


### Bug Fixes

* **routing:** coerce wasmRouter.snapCoordFull result — unblocks motto test ([1dfd2d8](https://github.com/polomarcus/common-trails/commit/1dfd2d824376b7f0e41fa44ed5add36baea0433b))
* **routing:** coerce wasmRouter.snapCoordFull result to plain array ([f248aa3](https://github.com/polomarcus/common-trails/commit/f248aa3d9e47e03d608c8184d63c528b546ba352))

## [0.40.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.39.0...frontend-v0.40.0) (2026-04-14)


### Features

* 15m vertex snap grid — Montpellier→Anduze 61km route found in Rust! ([4f15d27](https://github.com/polomarcus/common-trails/commit/4f15d27ce2b92c0c67f07f3bc425b5ccd1f87c57))
* 3 sport .fgraph files + build script + motto test update ([347dc1e](https://github.com/polomarcus/common-trails/commit/347dc1efd8a654d70fbe0d8ebe22ffa6f30d34b4))
* 3 WASM proposals via perpendicular offset (all &lt;5ms) ([7a47fcf](https://github.com/polomarcus/common-trails/commit/7a47fcf2bcdbbb314cd6686653b72f0e81181be6))
* component-aware bridging — 31K bridges instead of 2.3M, graph connected ([9095335](https://github.com/polomarcus/common-trails/commit/909533534d45e41630665dab619e8be257440e45))
* engine marker + HashSet dedup + CH-only routing path ([b1ebb3b](https://github.com/polomarcus/common-trails/commit/b1ebb3b145ba902fbf20079be4ad1682f0282034))
* full routing engine in Rust WASM — cost model, graph, Dijkstra, proposals, stats ([d9dad51](https://github.com/polomarcus/common-trails/commit/d9dad51bc5441dd82e3207251099808ccbb884ee))
* **map:** ETA in hover tooltip + a11y + snap telemetry + 35 more unit tests ([3775345](https://github.com/polomarcus/common-trails/commit/37753453e2f63fcd5274dae76f912354322ab571))
* partitioned .fgraph files — per-region CH graphs ([1942492](https://github.com/polomarcus/common-trails/commit/194249292e71a64892e84ff6f30aec9016416e76))
* PMTiles heatmap display — single static file, CDN-served ([9c88975](https://github.com/polomarcus/common-trails/commit/9c88975872dac8fa3445e1f1362912b2bdd710e9))
* WASM router (Rust fast_paths CH) — 75KB binary, tests pass ([2535dec](https://github.com/polomarcus/common-trails/commit/2535dec7d85b1413ce74acb8b1b45be3802c220e))
* WASM router with pre-built .fgraph (CDN-ready) ([13eb486](https://github.com/polomarcus/common-trails/commit/13eb486359d01f5dcb5a44ca580088d06ae44c72))
* WASM router Worker integration (CH in Web Worker) ([bf07af5](https://github.com/polomarcus/common-trails/commit/bf07af5258bd3f44ffd0f4e87f71b98e3393e917))
* WASM snap for drag-and-drop + kill tile spam ([de7c609](https://github.com/polomarcus/common-trails/commit/de7c6092af7404460878c7ddae2ac4392b42151e))
* wire WASM-first routing in worker — clientRoute, proposals, snap, GeoJSON ([6284d14](https://github.com/polomarcus/common-trails/commit/6284d147bdb066288fdb21fa9f368f61d8a5dabc))


### Bug Fixes

* area.pb loads correct sport + JS graph fallback when WASM async ([b9ee8d4](https://github.com/polomarcus/common-trails/commit/b9ee8d45e91bc69584e19a29eaaa9cd89b135122))
* **ci:** retry alembic on DB connection race + sync lockfile ([daf3653](https://github.com/polomarcus/common-trails/commit/daf3653230472615a265cb795bfc859581223d57))
* generation-tracked WASM builds — eliminate Worker race conditions ([45fa2fe](https://github.com/polomarcus/common-trails/commit/45fa2fe62aa72131da83578a34c5151ba5688f52))
* **map:** toast queue + unit tests for pure lib functions ([393566d](https://github.com/polomarcus/common-trails/commit/393566d4e078cd710e9ae2b39df00249ea8ffca1))
* platform-independent graph serialization (CTDG binary format) ([4437a70](https://github.com/polomarcus/common-trails/commit/4437a7009c1793040daa43c26b1294f8442f27f3))
* rebuild .fgraph files with sport-aware cost model ([3fbe978](https://github.com/polomarcus/common-trails/commit/3fbe97887252103ce309ef5984eb987a4686a1ff))
* Rust clientRoute works for local routes, 50m bridging, 38 tests ([41d48d9](https://github.com/polomarcus/common-trails/commit/41d48d9b85857ee8c42c2ade1cec757f307e28a0))
* skip bridging on bulk mergeEdgesCtgb to prevent OOM ([91e6f52](https://github.com/polomarcus/common-trails/commit/91e6f52b4b368b474f345e51177ac64255d4cf62))
* skip duplicate loadWasm calls + add _fromRust marker for proposals ([3487571](https://github.com/polomarcus/common-trails/commit/348757169f2a169dff139a38e17f7e527799ef70))
* update inlined WasmRouter class with ALL new WASM bindings ([f0e8d9b](https://github.com/polomarcus/common-trails/commit/f0e8d9beae9a6558edfa3ac2c4fea094065d4e42))
* wire WASM Dijkstra graph build + improve motto test logging ([b39fecc](https://github.com/polomarcus/common-trails/commit/b39fecc55257218a549002f33c3bf18f049cbb82))

## [0.39.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.38.0...frontend-v0.39.0) (2026-04-01)


### Features

* OSM road network as routing base layer ([#177](https://github.com/polomarcus/common-trails/issues/177)) ([214dcd6](https://github.com/polomarcus/common-trails/commit/214dcd62d140161d00eaf051d4af095bd2debcbf))

## [0.38.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.37.5...frontend-v0.38.0) (2026-03-31)


### Features

* i8n + CI lint + broken import test after .fit support ([#175](https://github.com/polomarcus/common-trails/issues/175)) ([dacc29c](https://github.com/polomarcus/common-trails/commit/dacc29cf52d8272afec84eae5d23df133cd99488))

## [0.37.5](https://github.com/polomarcus/common-trails/compare/frontend-v0.37.4...frontend-v0.37.5) (2026-03-30)


### Bug Fixes

* search placeholder "Rechercher une ville" + keep prod tile URL fallback ([5220e7c](https://github.com/polomarcus/common-trails/commit/5220e7c6dbd1fa2645e266a8e7e7f0a1f6160225))

## [0.37.4](https://github.com/polomarcus/common-trails/compare/frontend-v0.37.3...frontend-v0.37.4) (2026-03-30)


### Bug Fixes

* bottom-left overlays padded above beta banner ([2be6a2a](https://github.com/polomarcus/common-trails/commit/2be6a2a1c3340ad0d866d390a8a66665cfaef5dc))

## [0.37.3](https://github.com/polomarcus/common-trails/compare/frontend-v0.37.2...frontend-v0.37.3) (2026-03-30)


### Bug Fixes

* rename "Voyage" to "Collection" on map route view ([fe99bae](https://github.com/polomarcus/common-trails/commit/fe99baec49b6d4b1d2bb9091819f4208e7ae78d5))

## [0.37.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.37.1...frontend-v0.37.2) (2026-03-30)


### Bug Fixes

* compare routes — map no longer freezes + routes are clickable ([3a3be68](https://github.com/polomarcus/common-trails/commit/3a3be686bb4ed647ecfc9ef954ba012cf585e092))

## [0.37.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.37.0...frontend-v0.37.1) (2026-03-30)


### Bug Fixes

* trace tooltip shows date + elevation, click selects on map ([da6ab59](https://github.com/polomarcus/common-trails/commit/da6ab59790f51a65cb19229826c27891e326e114))

## [0.37.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.36.0...frontend-v0.37.0) (2026-03-30)


### Features

* heatmap ingestion feedback after GPX import ([2709878](https://github.com/polomarcus/common-trails/commit/27098782f0343b60ceea409dafde44255b906bba))

## [0.36.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.35.0...frontend-v0.36.0) (2026-03-30)


### Features

* heatmap glow polish + Garmin .fit import + multi-source support ([474bd91](https://github.com/polomarcus/common-trails/commit/474bd913fadd00877ccf1d6484345b722aad3749))

## [0.35.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.34.0...frontend-v0.35.0) (2026-03-30)


### Features

* drag & drop GPX zone + sport pills + styled Strava warning modal ([a472c81](https://github.com/polomarcus/common-trails/commit/a472c81c0687cad122315dfa5ea50265430c8d09))

## [0.34.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.33.1...frontend-v0.34.0) (2026-03-30)


### Features

* inline GPX upload on Strava page — no need to go to /map ([31b9d3d](https://github.com/polomarcus/common-trails/commit/31b9d3d19aad4ba1847772fe8cdb050b349d6e9f))

## [0.33.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.33.0...frontend-v0.33.1) (2026-03-30)


### Bug Fixes

* clarify Strava export steps — reassure it doesn't delete account ([c498968](https://github.com/polomarcus/common-trails/commit/c498968505691a0f467418544a5ae5bfd2cca6e1))

## [0.33.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.32.0...frontend-v0.33.0) (2026-03-30)


### Features

* GPX import as primary CTA, Strava import as secondary with confirm ([9a62275](https://github.com/polomarcus/common-trails/commit/9a62275a077f1a35a05a65f50b8a65b47fd3f090))

## [0.32.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.31.0...frontend-v0.32.0) (2026-03-30)


### Features

* show GPX bulk export tip before Strava import starts ([6bd4bc1](https://github.com/polomarcus/common-trails/commit/6bd4bc1b1653f6af8bede306bd5dfa51cf77e565))

## [0.31.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.30.1...frontend-v0.31.0) (2026-03-30)


### Features

* suggest GPX bulk export when Strava import is slow ([85b118d](https://github.com/polomarcus/common-trails/commit/85b118d7bc93e196340ba48237f361140e1cb9bf))

## [0.30.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.30.0...frontend-v0.30.1) (2026-03-29)


### Bug Fixes

* MVT tile URL must be absolute for MapLibre + handle sport=all ([#155](https://github.com/polomarcus/common-trails/issues/155)) ([bf599a7](https://github.com/polomarcus/common-trails/commit/bf599a708dd1c224b000a715e63650afd58cd033))

## [0.30.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.29.1...frontend-v0.30.0) (2026-03-29)


### Features

* stuck import detection + map link during Strava import ([#153](https://github.com/polomarcus/common-trails/issues/153)) ([9bc0ccd](https://github.com/polomarcus/common-trails/commit/9bc0ccd9e0f1e9b9953b11ffcc2eba60c9bea31a))

## [0.29.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.29.0...frontend-v0.29.1) (2026-03-29)


### Bug Fixes

* heatmap hardening — idempotent migration, pruning, error handling ([#149](https://github.com/polomarcus/common-trails/issues/149)) ([5a6bf7a](https://github.com/polomarcus/common-trails/commit/5a6bf7acb7db01303ece5479db32c3c114106feb))

## [0.29.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.28.1...frontend-v0.29.0) (2026-03-29)


### Features

* MVT vector tiles + partition heat_edges + incremental rebuild ([#147](https://github.com/polomarcus/common-trails/issues/147)) ([284389c](https://github.com/polomarcus/common-trails/commit/284389c84f7f3e1947d7257ea82981e2b2dd7e69))

## [0.28.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.28.0...frontend-v0.28.1) (2026-03-29)


### Bug Fixes

* frontend-only routing — bridge cost ×3, undo preserves metadata, free mode off-heatmap ([5950bdf](https://github.com/polomarcus/common-trails/commit/5950bdf11a74e7347fbe10a7e7892c9ad89826bb))
* ruff lint fixes for CDN write-through + protobuf ([7479e1b](https://github.com/polomarcus/common-trails/commit/7479e1b55e2e63ff4949687806414351f52eba10))
* TS strict mode graph_pb access + update cache-control test assertion ([4c0ad2f](https://github.com/polomarcus/common-trails/commit/4c0ad2fb4936168d09f8dfe093090c1d42e30bd4))

## [0.28.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.27.0...frontend-v0.28.0) (2026-03-29)


### Features

* serve CTGB protobuf from CDN — 44% smaller than JSON ([2d5e6f7](https://github.com/polomarcus/common-trails/commit/2d5e6f748165ac012c3deb68123942f13c321ceb))

## [0.27.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.26.0...frontend-v0.27.0) (2026-03-29)


### Features

* CDN write-through cache implementation ([6774dc5](https://github.com/polomarcus/common-trails/commit/6774dc512ad26349b2fa95b85350f5aab5b49f4a))

## [0.26.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.25.0...frontend-v0.26.0) (2026-03-28)


### Features

* add share button that copies collection URL to clipboard ([9dd0d16](https://github.com/polomarcus/common-trails/commit/9dd0d16fffc8722ff0ef36eb9d1299551326dc54))
* collections page overhaul — rename, GT seed, POI placement ([565aef5](https://github.com/polomarcus/common-trails/commit/565aef58cb147fe0ea47b94e55a585028e204636))
* collections page overhaul — rename, GT seed, POI placement, UX fixes ([a09f969](https://github.com/polomarcus/common-trails/commit/a09f969d1914d9007a1ffb776c54704d01ba5f3d))


### Bug Fixes

* add missing sport+requestId guards on sequential refinement callback ([aa03f87](https://github.com/polomarcus/common-trails/commit/aa03f875bf9eae643ae10232464a9c98862444e7))
* broken /login link → redirect to home with redirect param ([60bab36](https://github.com/polomarcus/common-trails/commit/60bab36842c332ed315966c024987147f33bf7c4))
* dedup compare route IDs and exclude primary route ([b3a8a3b](https://github.com/polomarcus/common-trails/commit/b3a8a3bd72baa56bcb726e1eebaf4500e4273ede))
* redesign collection detail — action toolbar at top, fix fork 401 ([438e935](https://github.com/polomarcus/common-trails/commit/438e9356f5dc971c0020054f923bf9f372b1a11d))

## [0.25.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.24.2...frontend-v0.25.0) (2026-03-28)


### Features

* run GPS upgrade in Cloud Run Job (fix stuck 0/1394) ([7282c84](https://github.com/polomarcus/common-trails/commit/7282c84c8fe9037b6e70b6c7bf074f08f3a01863))
* viewport-based binary graph loading (area.pb) — 44% smaller ([7c56779](https://github.com/polomarcus/common-trails/commit/7c56779978a4f01ac8ba6056810672856892d5cb))


### Bug Fixes

* deterministic user_id hash + SVG label clipping on landing page ([80df372](https://github.com/polomarcus/common-trails/commit/80df372af847f16be8694dcb6c11318821b2a7ff))


### Miscellaneous

* release 0.7.53 ([#125](https://github.com/polomarcus/common-trails/issues/125)) ([1991168](https://github.com/polomarcus/common-trails/commit/19911686878efabfb645f7ac0692786cd3666045))

## [0.24.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.24.1...frontend-v0.24.2) (2026-03-25)


### Bug Fixes

* collection page overlapping beta banner ([#120](https://github.com/polomarcus/common-trails/issues/120)) ([335e5e1](https://github.com/polomarcus/common-trails/commit/335e5e10a1dd758d4caaae29527bb851914d2a86))

## [0.24.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.24.0...frontend-v0.24.1) (2026-03-25)


### Bug Fixes

* restore missing model fields and fix lint errors breaking CI ([#118](https://github.com/polomarcus/common-trails/issues/118)) ([cde23ab](https://github.com/polomarcus/common-trails/commit/cde23ab1558a57f40f0026a313b0f2b19c44baac))

## [0.24.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.23.1...frontend-v0.24.0) (2026-03-24)


### Features

* resume import progress on Strava page revisit ([d81759b](https://github.com/polomarcus/common-trails/commit/d81759b41fd3f6f5e2ea89d4aa0731ae3b36a14c))

## [0.23.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.23.0...frontend-v0.23.1) (2026-03-24)


### Bug Fixes

* skip Overpass OSM tile fetching during bulk import ([11fec32](https://github.com/polomarcus/common-trails/commit/11fec321f8ef1046ee5e13d23648d9438ff31a41))

## [0.23.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.22.2...frontend-v0.23.0) (2026-03-24)


### Features

* heatmap edge clustering — merge near-duplicate GPS edges ([#108](https://github.com/polomarcus/common-trails/issues/108)) ([50e96e0](https://github.com/polomarcus/common-trails/commit/50e96e05a603df70058fab1d851768ddaab3aba5))

## [0.22.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.22.1...frontend-v0.22.2) (2026-03-22)


### Bug Fixes

* show email in account menu, disable prod seeds, rename to Chemins communs ([#99](https://github.com/polomarcus/common-trails/issues/99)) ([7c69a45](https://github.com/polomarcus/common-trails/commit/7c69a45ad4750ca54dc9b763dc003d241dce0cc6))

## [0.22.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.22.0...frontend-v0.22.1) (2026-03-22)


### Bug Fixes

* reduce DFCI routing dominance + move-waypoint regression ([#91](https://github.com/polomarcus/common-trails/issues/91)) ([7931237](https://github.com/polomarcus/common-trails/commit/79312378a6503fd8d431e95cb781b441ca121bdb))

## [0.22.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.21.4...frontend-v0.22.0) (2026-03-21)


### Features

* public routes panel on map + discover viewport filtering ([#89](https://github.com/polomarcus/common-trails/issues/89)) ([57342d8](https://github.com/polomarcus/common-trails/commit/57342d876b7fb36ba8ef834ebdab33847a05750d))

## [0.21.4](https://github.com/polomarcus/common-trails/compare/frontend-v0.21.3...frontend-v0.21.4) (2026-03-21)


### Bug Fixes

* remove backend routing E2E tests, fix math shadow bug ([#86](https://github.com/polomarcus/common-trails/issues/86)) ([f5665be](https://github.com/polomarcus/common-trails/commit/f5665beee98ecfb0b18246b75a09392f604a56ad))

## [0.21.3](https://github.com/polomarcus/common-trails/compare/frontend-v0.21.2...frontend-v0.21.3) (2026-03-21)


### Bug Fixes

* **strava:** redesign import page + ETA + fix jokes ([#85](https://github.com/polomarcus/common-trails/issues/85)) ([5430828](https://github.com/polomarcus/common-trails/commit/54308285d8039658ef2b21b1cc09b7a7e59b3be6))

## [0.21.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.21.1...frontend-v0.21.2) (2026-03-21)


### Bug Fixes

* logout cookie deletion + mobile landing page ([#83](https://github.com/polomarcus/common-trails/issues/83)) ([ff91be6](https://github.com/polomarcus/common-trails/commit/ff91be6d6acb3d27871283cb66821dbfff6b798a))

## [0.21.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.21.0...frontend-v0.21.1) (2026-03-21)


### Bug Fixes

* E2E auth, Strava import progress, mobile landing, Cloud Run Job DB ([#81](https://github.com/polomarcus/common-trails/issues/81)) ([4e9b4e4](https://github.com/polomarcus/common-trails/commit/4e9b4e4d5605ae57ae5b2d0fce8b6e70081d9714))

## [0.21.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.20.0...frontend-v0.21.0) (2026-03-20)


### Features

* serve frontend from Cloud Run + validation fix + trail cache ([#79](https://github.com/polomarcus/common-trails/issues/79)) ([0ace3bc](https://github.com/polomarcus/common-trails/commit/0ace3bc8c4e6e412c3e87ba67f061b6280e2052f))

## [0.20.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.19.0...frontend-v0.20.0) (2026-03-20)


### Features

* surface, elevation, routing fixes & route management UX overhaul ([#77](https://github.com/polomarcus/common-trails/issues/77)) ([dea225f](https://github.com/polomarcus/common-trails/commit/dea225f97930a82b1770368219b6c9eff8e22ff2))

## [0.19.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.18.0...frontend-v0.19.0) (2026-03-17)


### Features

* French cyclist terminology for GitHub-like features ([#75](https://github.com/polomarcus/common-trails/issues/75)) ([243c31c](https://github.com/polomarcus/common-trails/commit/243c31c005f73a1a575d68ca15fd46bf4902a8cd))

## [0.18.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.17.0...frontend-v0.18.0) (2026-03-17)


### Features

* colorblind-safe sport colors + DFCI slope exemption ([#73](https://github.com/polomarcus/common-trails/issues/73)) ([9ab669f](https://github.com/polomarcus/common-trails/commit/9ab669ff0983a708d49d67fc62def93ca36ea7ff))

## [0.17.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.16.0...frontend-v0.17.0) (2026-03-17)


### Features

* simplified layers panel + color-blind accessible heatmap & elev… ([#71](https://github.com/polomarcus/common-trails/issues/71)) ([c02907c](https://github.com/polomarcus/common-trails/commit/c02907c61b2df24567b5c7552f30c5cc8e8528f9))

## [0.16.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.15.0...frontend-v0.16.0) (2026-03-16)


### Features

* Sentry routing observability + route sharing + OG previews ([adaf6f3](https://github.com/polomarcus/common-trails/commit/adaf6f3bb3440c15ead8cf87fde7aaead61a0a57))

## [0.15.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.14.0...frontend-v0.15.0) (2026-03-13)


### Features

* Strava-only login + routing audit fixes ([#65](https://github.com/polomarcus/common-trails/issues/65)) ([7b83487](https://github.com/polomarcus/common-trails/commit/7b83487575610306ad7017587af51591f099988e))

## [0.14.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.13.0...frontend-v0.14.0) (2026-03-12)


### Features

* broaden running sport routing + parallelize external fallback ([#62](https://github.com/polomarcus/common-trails/issues/62)) ([8e6d4bc](https://github.com/polomarcus/common-trails/commit/8e6d4bce1be2ed65541f5e381baed6ab1fd41b27))

## [0.13.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.12.0...frontend-v0.13.0) (2026-03-12)


### Features

* two-phase Strava import — polylines fast, then batched GPS upgrade ([#60](https://github.com/polomarcus/common-trails/issues/60)) ([7462445](https://github.com/polomarcus/common-trails/commit/7462445208904b577d73b737c78418c7de6cdfeb))

## [0.12.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.11.0...frontend-v0.12.0) (2026-03-12)


### Features

* cell coverage layer, SPA server fix, top nav account link ([#57](https://github.com/polomarcus/common-trails/issues/57)) ([f16457b](https://github.com/polomarcus/common-trails/commit/f16457ba93d1c6316899c1748f7c9b2dcd40ff88))

## [0.11.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.10.3...frontend-v0.11.0) (2026-03-11)


### Features

* add "Couverture cellules" user cell coverage map layer ([2d7be77](https://github.com/polomarcus/common-trails/commit/2d7be77abe399d73e278a733629dd6b7c43b1024))
* add GitHub-like Tags & Pull Requests UI for routes ([7e95e58](https://github.com/polomarcus/common-trails/commit/7e95e5854314cc117c03690b3f505940d96b239f))


### Bug Fixes

* replace python http.server with SPA-aware static server ([8a8555b](https://github.com/polomarcus/common-trails/commit/8a8555b3f847f510d016c60c5f8da26dab881935))

## [0.10.3](https://github.com/polomarcus/common-trails/compare/frontend-v0.10.2...frontend-v0.10.3) (2026-03-11)


### Bug Fixes

* non-blocking startup + Cloud Run stability improvements ([#49](https://github.com/polomarcus/common-trails/issues/49)) ([5169daa](https://github.com/polomarcus/common-trails/commit/5169daadcd6b5f66fb99e439d934f3490746a48e))

## [0.10.2](https://github.com/polomarcus/common-trails/compare/frontend-v0.10.1...frontend-v0.10.2) (2026-03-11)


### Bug Fixes

* DFCI cache write to /tmp + show skipped count in Strava UI ([#46](https://github.com/polomarcus/common-trails/issues/46)) ([2978c43](https://github.com/polomarcus/common-trails/commit/2978c43139cb7b6bb8457a9085c969d730b29e1b))

## [0.10.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.10.0...frontend-v0.10.1) (2026-03-11)


### Bug Fixes

* GCS routing — remove trailingSlash, fix basePath for all navigations ([#44](https://github.com/polomarcus/common-trails/issues/44)) ([e99aa77](https://github.com/polomarcus/common-trails/commit/e99aa77aaafce48e2c033478c410591361a47179))

## [0.10.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.9.0...frontend-v0.10.0) (2026-03-11)


### Features

* add cold start wakeup banner for Cloud Run beta ([#42](https://github.com/polomarcus/common-trails/issues/42)) ([c23c04e](https://github.com/polomarcus/common-trails/commit/c23c04e7437c17c995f6f9c1a9b10171f27c6ce5))

## [0.9.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.8.1...frontend-v0.9.0) (2026-03-11)


### Features

* migrate backend from in-memory dicts to PostgreSQL ([#34](https://github.com/polomarcus/common-trails/issues/34)) ([dea9abb](https://github.com/polomarcus/common-trails/commit/dea9abb1d0868ecb02004302c76ca21628698778))

## [0.8.1](https://github.com/polomarcus/common-trails/compare/frontend-v0.8.0...frontend-v0.8.1) (2026-03-11)


### Bug Fixes

* backend ready on API response, not edge count + REST API copies ([#32](https://github.com/polomarcus/common-trails/issues/32)) ([d1e33c9](https://github.com/polomarcus/common-trails/commit/d1e33c9d98da363a4a1c5a802d9ef6f941152880))

## [0.8.0](https://github.com/polomarcus/common-trails/compare/frontend-v0.7.0...frontend-v0.8.0) (2026-03-10)


### Features

* activity/route detail pages + shared map/elevation components + sidebar UX ([86a80a1](https://github.com/polomarcus/common-trails/commit/86a80a18f77295011b482862c0dd634a8e23b800))
* direction-aware MTB routing, Sentry perf tracing, UX improvements ([aced668](https://github.com/polomarcus/common-trails/commit/aced668e67fc0ed11a5e4a56f98d1776d1b469a2))
* drag waypoint + perso-first routing + route page + home redirect + Bonjour ([0d81c6d](https://github.com/polomarcus/common-trails/commit/0d81c6d88c9d528481585d267dfdc5ccc79f96ed))
* drag waypoint, perso-first routing, route page + variants, home redirect, "Bonjour" ([664f465](https://github.com/polomarcus/common-trails/commit/664f465d6370bf1df64bf3ad6dcefe0b80d0558a))
* elevation profile on activity detail + Strava altitude stream ([24eedb6](https://github.com/polomarcus/common-trails/commit/24eedb663a02660666e51fb1cde591d8e2360940))
* elevation profile SVG + 3D GPX coords + coord unpack fixes ([3c36570](https://github.com/polomarcus/common-trails/commit/3c365707f6b4177db2374b8d587176fd511c2a71))
* GCP auto-deploy on push to main + infra cleanup ([dfc0554](https://github.com/polomarcus/common-trails/commit/dfc0554793d9e549588eb00acaa80520564ea172))
* GPX map, route editor, heatmap trails + OSRM routing (K=2) ([b345fe4](https://github.com/polomarcus/common-trails/commit/b345fe470aa0cb014d3d5e27c1d4529d131427c5))
* heatmap pastel + Mon Compte stats link + route save → detail page ([3e28c52](https://github.com/polomarcus/common-trails/commit/3e28c52e0b86103a90021182e4355c4b4c345df3))
* heatmap sport filter (Route / VTT / Gravel / Off-road / Tous) ([e5e6b9b](https://github.com/polomarcus/common-trails/commit/e5e6b9b350f5807a5ffcd02c7f16595c8a50333c))
* home redesign, Strava real import, Garmin tutorial, sidebar glow, stats highlight ([522f54c](https://github.com/polomarcus/common-trails/commit/522f54c54eeaca07d64052c679f12b93647eacd4))
* IGN basemap, trace click area, route name input, ?route= URL loading ([e8e925a](https://github.com/polomarcus/common-trails/commit/e8e925a79dfe39c46a06f804b9ac1fd0f45f894e))
* IGN BDTopo-pgr routing engine + toggle Auto/OSRM/IGN ([86a0a0c](https://github.com/polomarcus/common-trails/commit/86a0a0c2b0128d799d43e4a98d4412221e47be12))
* Komoot tutorial modal + redirect to /map after Strava import ([c1eb42e](https://github.com/polomarcus/common-trails/commit/c1eb42efb260fad2b50ab32025968f03d9f093a3))
* map UX improvements + 6 bug fixes ([#6](https://github.com/polomarcus/common-trails/issues/6)) ([44500d0](https://github.com/polomarcus/common-trails/commit/44500d06993f60687a1253dc5a0eda1b681dd0fa))
* popup trace cliquable + navigation stats→carte/discover ([42c398a](https://github.com/polomarcus/common-trails/commit/42c398ab3f0b2482088a7332d8da5af4283c877d))
* port 8787, Strava OAuth, heatmap bbox, seed activities + routes, UX polish ([93a2ebb](https://github.com/polomarcus/common-trails/commit/93a2ebbb223b9b1d58707c9a96935a4d7ec34254))
* public routes sidebar tab + Strava link + route name clickable ([e054691](https://github.com/polomarcus/common-trails/commit/e054691bf5dcd7afba14d752cd5e57c81e6a1637))
* real tile map + detailed elevation chart + parent fork comparison + edit sport + sidebar sort ([9b1857f](https://github.com/polomarcus/common-trails/commit/9b1857fc50e0b86f3092347baac8bb16af29d5e6))
* recalculate route when sport or engine changes ([2e1b75a](https://github.com/polomarcus/common-trails/commit/2e1b75afd93cb08ad6fbbbf4f6448936d7812e89))
* redesign Discover page — nav, cards grid, map link, empty state CTA ([18a1e9f](https://github.com/polomarcus/common-trails/commit/18a1e9f5e9bd739d2decd41fe63f0ab76fa8319d))
* routing anti-détour + quality score + Panoramax markers ([30d19cd](https://github.com/polomarcus/common-trails/commit/30d19cd50f0aa759d70dec435611b2a4f88934aa))
* seed routes + fix discover + UX improvements ([5556990](https://github.com/polomarcus/common-trails/commit/555699059f26dfb74a9f3a53574348a7019d8961))
* sidebar traces par proximité + fix JWT 7j + admin@admin + heatmap K=1 ([#7](https://github.com/polomarcus/common-trails/issues/7)) ([377f14a](https://github.com/polomarcus/common-trails/commit/377f14ab1e8db2bd8a18c2e755e68319d2577343))
* smart routing — heatmap → personal traces → OSRM ([#8](https://github.com/polomarcus/common-trails/issues/8)) ([8fc0df6](https://github.com/polomarcus/common-trails/commit/8fc0df618b215a8601a080749500916716797870))
* **stats:** fun distance comparisons + top 5 clickable records ([b4566e6](https://github.com/polomarcus/common-trails/commit/b4566e645c7e175b30e287e5b2b9bc46c4f42280))
* **step-6:** add map UI, Quick Connect, Playwright E2E tests, and CI ([2989cae](https://github.com/polomarcus/common-trails/commit/2989cae9a5b9e6449ffda6202aff959b033702f2))
* **step-7:** add discover heatmap and stats UI with profile system ([9dd72e6](https://github.com/polomarcus/common-trails/commit/9dd72e635e9f100e7c3dbe57ee27d25864141d01))
* switch basemap to OpenFreeMap vector tiles + basemap switcher ([8286424](https://github.com/polomarcus/common-trails/commit/8286424bb2fa8628a00043ab43d02010f5c20292))
* trace sidebar — fitBounds centering + detail panel (date, fork to route) ([a745346](https://github.com/polomarcus/common-trails/commit/a745346f98baafd2248fb21348d509d346a4f63c))
* user menu on map — logout, Strava sync, Garmin tutorial, GPX import ([347e8aa](https://github.com/polomarcus/common-trails/commit/347e8aadb5f0a3c5b8feac4eba7a957252a1990a))
* UX improvements — drag fix, heatmap pastel, stats, Mon Compte ([7b1863c](https://github.com/polomarcus/common-trails/commit/7b1863c44197f6f574a5055ff07e374ca5c52d51))


### Bug Fixes

* CI — popup bloque les clics carte + import GPX dans menu utilisateur ([f4d3da0](https://github.com/polomarcus/common-trails/commit/f4d3da0bc615b6dc9652a71fef0e837ea0ea9724))
* **ci:** add CSS type declaration for maplibre-gl import in Next.js 16 ([d3f66ba](https://github.com/polomarcus/common-trails/commit/d3f66bad0ed8411b7fd085df9e861d1c220c4db3))
* **ci:** bump @playwright/test to 1.51.1 to satisfy next 16.1.6 peer dep ([0bbb08a](https://github.com/polomarcus/common-trails/commit/0bbb08aff0501f68388d7a3685e7e0b415afa8c8))
* **ci:** CSS type declaration for maplibre-gl — Next.js 16 TS build ([27c8aa3](https://github.com/polomarcus/common-trails/commit/27c8aa3dfb6673767ebaa306cc959a77b628f460))
* **ci:** fix 3 maplibre-gl 4.x TS strict mode errors in Map.tsx ([14935c2](https://github.com/polomarcus/common-trails/commit/14935c2f9062ab9e14ac090aad0ae644953619e1))
* **ci:** replace [@ts-expect-error](https://github.com/ts-expect-error) with [@ts-ignore](https://github.com/ts-ignore) for maplibre Map constructor ([0ac4c86](https://github.com/polomarcus/common-trails/commit/0ac4c86ea6c202b0bc361bf6d6cec58cd63f934e))
* **ci:** type OFFLINE_STYLE as StyleSpecification to fix readonly layers error ([2fca74a](https://github.com/polomarcus/common-trails/commit/2fca74a2321b1b190ab4b394e7b7355eb70a3339))
* drag & drop crash — preserve anchor structure after sport/engine recalculation ([b0396c9](https://github.com/polomarcus/common-trails/commit/b0396c940bff2d92fc1de43ca3fcc087c62417e1))
* drag waypoint index + route save display + heatmap precompute ([7852cb1](https://github.com/polomarcus/common-trails/commit/7852cb1f90825178aa64420323ee5334785548b4))
* E2E test failures — duplicate testid, redirect timing, fork geometry ([237c8e8](https://github.com/polomarcus/common-trails/commit/237c8e88de99263801642958c34b50ee14711f42))
* GCS frontend asset paths, Sentry PII, hide dev credentials ([#18](https://github.com/polomarcus/common-trails/issues/18)) ([18800c2](https://github.com/polomarcus/common-trails/commit/18800c2c1c6da55afd17d001961020620fb0badb))
* GCS page refresh + Strava redirect URI ([#21](https://github.com/polomarcus/common-trails/issues/21)) ([542dac7](https://github.com/polomarcus/common-trails/commit/542dac700c4760ce7c9c78cf7f328be6b64736b0))
* hybrid diversity backfill for Luberon proposals ([#15](https://github.com/polomarcus/common-trails/issues/15)) ([986d16d](https://github.com/polomarcus/common-trails/commit/986d16daa9e54799983899e1bf1d84bf2b10aa79))
* line-drag splice index + route display after save + heatmap precompute cache ([13d0778](https://github.com/polomarcus/common-trails/commit/13d077814743aee032d8781e9d72a25195a05f36))
* redirect only if already-logged-in at mount + "Connecté" badge in logged-in view ([5128bdb](https://github.com/polomarcus/common-trails/commit/5128bdbb0fe54e1b5489e666ae16645679f46462))
* resolve 4 E2E test failures ([20fe45c](https://github.com/polomarcus/common-trails/commit/20fe45cf2a47a3736573f47fe2a0931ef652fbe5))
* revert OSRM profile for gravel/mtb/offroad from foot to cycling ([9a6a96c](https://github.com/polomarcus/common-trails/commit/9a6a96c3a62a5015ac293e54098f08523b99363d))
* selected activity highlight + Discover page fixes ([ccd16b7](https://github.com/polomarcus/common-trails/commit/ccd16b78904f8f73b0bb670cedff7da5d5c81ae6))
* stats 'Tout' default + map routing + unique_cells bug ([72b375b](https://github.com/polomarcus/common-trails/commit/72b375b736308f6f502e25a017318e9ef2228093))
* stats 'Tout' default + map routing + unique_cells bug ([828f401](https://github.com/polomarcus/common-trails/commit/828f401d51ffa996767af0b60dc312fcdb1c6698))
* stats "Découvrir" → "Itinéraires similaires" avec pré-sélection du sport ([f388cd8](https://github.com/polomarcus/common-trails/commit/f388cd8f9e7594508287be1d4da5bffb98aab670))
* UX bugfixes — waypoint restore, drag ghost, Panoramax hover ([#12](https://github.com/polomarcus/common-trails/issues/12)) ([594b5a4](https://github.com/polomarcus/common-trails/commit/594b5a4f4668b20c7f0f6d45190f41d27f9b72a5))


### Miscellaneous

* align runtimes to python 3.13 and nextjs 16 ([79ec4d3](https://github.com/polomarcus/common-trails/commit/79ec4d35530170a0806ceec33fe77a51e04f7db8))
