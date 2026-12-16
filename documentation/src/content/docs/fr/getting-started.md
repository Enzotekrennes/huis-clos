---
title: Démarrage
description: Installer le projet, le lancer en local avec son relais, lancer les tests et régler la seule variable d'environnement qu'il lit.
---

Tout tourne sur votre machine : la page et le relais sont servis ensemble par le serveur de développement. Aucun compte Cloudflare n'est nécessaire avant le [déploiement](/fr/deployment/).

## Prérequis

- **Node.js** `^22.13.0 || >=24` (champ `engines` de `package.json`), avec npm.
- Pour les tests de parcours seulement : le navigateur **Chromium** de Playwright, à installer une fois avec `npx playwright install chromium`.

## Installer

Depuis la racine du dépôt :

```bash
npm ci
```

## Lancer en local

```bash
npm run dev
```

Vite affiche l'adresse locale (port 5173 s'il est libre). Le plugin Cloudflare fait tourner le Worker et son Durable Object dans le runtime Workers local, sur la même origine que la page : le relais auquel vous parlez est le vrai.

Ensuite :

1. Ouvrez l'adresse et choisissez **Créer une salle**.
2. Choisissez un pseudo, par exemple Alice.
3. Copiez le lien de la salle, ouvrez-le dans un second onglet et choisissez un autre pseudo, par exemple Bob.

Deux onglets du même navigateur sont deux personnes différentes : chaque onglet garde sa propre identité.

## Lancer les tests

| Commande               | Ce qu'elle vérifie                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`         | ESLint avec les règles typées, la présence de TSDoc sur chaque fonction, et la règle qui impose d'importer un domaine par son `index.ts`.                     |
| `npm run typecheck`    | TypeScript, sur la page, le Worker, les fichiers de configuration et les scripts.                                                                             |
| `npm test`             | Tests unitaires et d'intégration avec Vitest, en deux projets : `app` (le code de `src/`, sous jsdom) et `worker` (le relais, dans le runtime Workers local). |
| `npm run test:e2e`     | Parcours à deux onglets avec Playwright, dans Chromium.                                                                                                       |
| `npm run format:check` | Le formatage Prettier.                                                                                                                                        |

`npm run test:e2e` construit le bundle de production et le sert avec `vite preview` sur le port 4173. Définissez `E2E_PORT` pour en utiliser un autre.

Le protocole a ses propres vecteurs de test publiés dans `test-vectors/`, rejoués par les tests unitaires :

```bash
npx vitest run src/protocol/x3dh/x3dh.vectors.test.ts src/protocol/double-ratchet/double-ratchet.vectors.test.ts
```

## Variables d'environnement

L'app lit un seul réglage, au moment du build. Vite le lit dans `.env` (jamais commité) ou dans l'environnement ; `.env.example` le documente.

| Variable           | Obligatoire                            | Sens                                                                                                                                                                             |
| ------------------ | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_CONTACT_URL` | Non en local ; oui pour un déploiement | Où un visiteur peut joindre la personne qui fait tourner la démo : une adresse `https:` ou `mailto:`, affichée comme ligne de contact de la page « Données et confidentialité ». |

- Absente ou vide, la page s'affiche sans ligne de contact.
- Toute autre valeur qu'une adresse `https:` ou `mailto:` arrête le build.
- `npm run check:deploy` échoue tant que la valeur est absente ou invalide.
- Comme toute valeur `VITE_*`, elle se retrouve dans le bundle public : n'y mettez jamais de secret. L'app n'a besoin d'aucun secret.

## Autres scripts

| Commande                | Effet                                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| `npm run build`         | Vérifie les types, puis construit la page et le Worker dans `dist/`.                               |
| `npm run preview`       | Sert le bundle construit, avec le Worker construit dans le runtime Workers local.                  |
| `npm run format`        | Réécrit les fichiers avec Prettier.                                                                |
| `npm run types:worker`  | Régénère `worker-configuration.d.ts` à partir de `wrangler.jsonc`.                                 |
| `npm run assets:readme` | Enregistre de nouveau la démo animée (`docs/assets/demo.gif`) à partir de l'app en fonctionnement. |

## Construire cette documentation

Le site de documentation vit dans `documentation/`, avec son propre `package.json` et son propre lockfile. Il demande Node.js `>=22.23.4`, et les dépendances du projet racine doivent être installées, car la référence d'API est générée à partir du code de l'application.

```bash
cd documentation
npm ci
npm run dev        # local site
npm run build      # static site in documentation/dist/, with link validation
npm run docs:api   # regenerate the API reference only
```

Les pages sous `reference/` sont générées : corrigez le commentaire TSDoc dans le code, jamais la page.
