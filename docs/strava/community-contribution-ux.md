# Contribution communautaire — modèle UX (« pourquoi » vulgarisé + zéro douleur)

> Décision produit (Paul, 2026-07-12). Sous l'API Policy Strava, l'API ne peut PAS
> alimenter la carte commune (§5.4/§5.10). Le site ne se connecte plus à aucun compte
> tiers, ni pour la carte commune ni pour la carte perso : **un seul flux, le dépôt de
> fichiers**, avec un « pourquoi » vulgarisé et un dépôt le plus indolore possible.

## Le modèle en une phrase

> **Les fichiers que tu déposes = ta carte perso ET ta contribution au commun (ouvert, ODbL).**

- **Couche perso** (« Ma heatmap ») — tes traces entières, montrées seulement à toi.
- **Couche commune** — les mêmes traces, extrémités masquées, si elles sont datées.
  C'est la donnée de l'utilisateur, déposée par lui. Le seul chemin conforme.

---

## 1. Vulgariser le POURQUOI (copie user-facing, non juridique)

But : que l'utilisateur comprenne en 5 secondes pourquoi on lui demande un
fichier plutôt que « juste sa connexion Strava », sans jargon, en cadrant ça
comme un **acte positif** (reprendre la main sur SES données), pas une corvée.

**Encart de l'écran de dépôt** : `strava.archive.whyTitle` / `whyBody`
(`frontend/lib/translations/fr.ts` et `en.ts`), affiché par
`frontend/components/StravaArchiveImport.tsx`.

**Ton :** positif, empouvoirant, mission-driven (« reprendre la main sur des
données enfermées »), jamais « à cause des règles de Strava on doit… ». FR et EN en
parité. **Ne jamais écrire « anonymisées »** : les traces sont publiées précises, seuls
le départ et l'arrivée sont masqués ([`../privacy-model.md`](../privacy-model.md) §5).

---

## 2. Rendre le dépôt INDOLORE

### a. Onboarding de l'export (guidé, pas « débrouille-toi »)
- **Le plus rapide d'abord** : exporter quelques sorties récentes, pas à pas, pour
  Strava, Garmin, Komoot ou un autre GPS (`QuickExportGuide.tsx`). Deux minutes, sans
  attente.
- **L'historique complet ensuite** : l'aide pour demander son archive à Strava ou à
  Garmin, puis revenir déposer le `.zip` (ou le dossier déjà décompressé).
- **Le délai** : « Rappelle-moi » envoie un email 3 jours plus tard, annulé si l'archive
  arrive avant (`ArchiveReminder.tsx`).

### b. Ingestion progressive + idempotence
- Dépôt du `.zip` → job en arrière-plan. L'utilisateur n'attend pas.
- **Ré-upload = seules les nouvelles sorties sont ajoutées** (dédup par
  `file_hash` + idempotence cross-source). On ne redemande jamais de trier.
- Le sport est lu dans les fichiers ; le choisir est facultatif.
- Retour après coup par email : toujours pour une archive ; pour des fichiers isolés, au
  premier dépôt ou à partir de 5 sorties (`backend/app/services/import_recap.py`).

### c. Les rappels (`backend/app/services/reminders.py`)
Trois emails, chacun avec un lien qui les arrête tous les trois :
- l'archive demandée (à la demande de l'utilisateur) ;
- le premier dépôt, une seule fois, à un compte confirmé qui n'a rien déposé ;
- le ré-export, une fois par an au plus, à un contributeur dont les sorties datent.

### d. Futur « auto » du commun (hors Strava)
- Le vrai fire-and-forget communautaire viendra des sources aux conditions plus
  amicales : **upload direct appareil / Garmin / Wahoo / Komoot**. Direction, pas commencé.
