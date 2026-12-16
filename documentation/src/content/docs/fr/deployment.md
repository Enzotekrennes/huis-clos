---
title: Déploiement
description: Ce qu'il faut pour mettre l'app en ligne sur Cloudflare Workers, les trois commandes à lancer, ce que fait chaque réglage de wrangler.jsonc et ce qu'il faut vérifier ensuite.
---

La page et le relais se déploient ensemble comme **un seul Worker Cloudflare** : des fichiers statiques pour la page, et le Durable Object `RoomRelay` pour le relais. Il n'y a rien d'autre à héberger : ni serveur de base de données, ni secret, ni tâche planifiée.

:::caution
Un déploiement public met entre les mains d'inconnus un outil « pédagogique, non audité ». L'avertissement fait partie de l'interface ; gardez-le. Lisez d'abord [Modèle de menace et limites connues](/fr/threat-model/).
:::

## Ce qu'il faut

- Un **compte Cloudflare**. L'offre gratuite suffit : les Durable Objects y sont disponibles avec le stockage SQLite, qui est celui que le relais utilise.
- **Wrangler**, l'outil en ligne de commande de Cloudflare. C'est une dépendance de développement du projet : `npx wrangler` fonctionne donc après `npm ci`. Il doit être connecté au compte (`npx wrangler login`).
- Une **adresse de contact** pour `VITE_CONTACT_URL` : une adresse `https:` ou `mailto:` où les visiteurs peuvent joindre la personne qui fait tourner le déploiement. Elle s'affiche sur la page « Données et confidentialité » et se retrouve dans le bundle public.

## Les trois commandes

Depuis la racine du dépôt, avec `VITE_CONTACT_URL` définie dans l'environnement ou dans un fichier `.env` du mode production :

```bash
npm run check:deploy
npm run build
npx wrangler deploy
```

| Commande               | Ce qu'elle fait                                                                                                                                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check:deploy` | Lit `VITE_CONTACT_URL` comme le fera le build de production, et s'arrête avec le code de sortie 1 quand elle est absente ou invalide. Ne déploie rien et ne modifie aucun fichier.            |
| `npm run build`        | Vérifie les types, puis construit la page et le Worker. Le build refuse lui aussi une `VITE_CONTACT_URL` invalide, mais en accepte une absente : c'est pourquoi le contrôle passe en premier. |
| `npx wrangler deploy`  | Envoie le Worker construit et ses fichiers statiques sur le compte.                                                                                                                           |

Le site de documentation est un site statique distinct (`documentation/dist/`). Ces commandes ne le déploient pas.

## Ce que règle `wrangler.jsonc`, et pourquoi

| Réglage                                 | Valeur                                    | Pourquoi                                                                                                                                       |
| --------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                                  | Le nom du Worker                          | L'adresse publique en découle, sur `<name>.<subdomain>.workers.dev`. Le changer après la mise en ligne change l'adresse.                       |
| `main`                                  | `./worker/index.ts`                       | Point d'entrée du Worker : les routes et la classe du Durable Object.                                                                          |
| `compatibility_date`                    | Une date fixe                             | Fige le comportement du runtime Workers. Elle ne doit pas être postérieure à la date de sortie du runtime local sur lequel le projet est figé. |
| `upload_source_maps`                    | `true`                                    | Envoie les source maps du Worker avec lui : une erreur rapportée par l'hébergeur peut être rattachée au code source.                           |
| `workers_dev`                           | `true`                                    | La démo n'a pas de domaine à elle. Indiqué explicitement, parce que la valeur par défaut ne tient que tant qu'aucune route n'est déclarée.     |
| `preview_urls`                          | `false`                                   | Pas d'adresse publique par version envoyée : seule la version déployée est joignable.                                                          |
| `observability.logs.enabled`            | `true`                                    | Conserve les lignes que le Worker écrit lui-même : noms d'événements, codes d'erreur, noms de classes d'erreur, comptes.                       |
| `observability.logs.head_sampling_rate` | `1`                                       | Toutes les invocations : une panne de quota ou de relais est rare et ne doit pas disparaître à l'échantillonnage.                              |
| `observability.logs.invocation_logs`    | `false`                                   | Pas de journal automatique par requête : il enregistrerait `/ws/<roomId>`, et l'adresse d'une salle est ce qui y donne accès.                  |
| `observability.traces.enabled`          | `false`                                   | Les spans des traces décrivent eux aussi chaque requête.                                                                                       |
| `assets.not_found_handling`             | `single-page-application`                 | Les chemins inconnus reçoivent `index.html` : les adresses gérées côté client survivent à un rechargement.                                     |
| `assets.run_worker_first`               | `/api/*`, `/ws/*`                         | Seuls ces chemins exécutent le Worker. Tout le reste est servi comme fichier statique sans l'invoquer.                                         |
| `durable_objects.bindings`              | `ROOM_RELAY` → `RoomRelay`                | La liaison par laquelle le Worker atteint le relais d'une salle.                                                                               |
| `migrations`                            | `v1`, `new_sqlite_classes: ["RoomRelay"]` | Déclare `RoomRelay` comme un Durable Object à stockage SQLite.                                                                                 |

Après avoir modifié `wrangler.jsonc`, lancez `npm run types:worker` pour régénérer `worker-configuration.d.ts`.

## L'offre gratuite et ses quotas quotidiens

Le relais est dimensionné pour tenir dans l'offre gratuite. Voici les quotas quotidiens auxquels le code se réfère, tels que vérifiés dans la documentation de l'hébergeur en novembre 2026 ; ils repartent de zéro à 00:00 UTC.

| Quota                   | Quantité quotidienne gratuite |
| ----------------------- | ----------------------------- |
| Requêtes Worker         | 100 000                       |
| Requêtes Durable Object | 100 000                       |
| Lignes lues             | 5 millions                    |
| Lignes écrites          | 100 000                       |

Un message WebSocket entrant compte pour un vingtième de requête, et les requêtes vers les fichiers statiques n'invoquent pas le Worker. Vérifiez les chiffres en vigueur avant de vous y fier.

Quand un quota est épuisé, l'interface le dit et indique quand le service reprend. Voir [Exploitation](/fr/operations/#quand-le-quota-quotidien-est-atteint).

## Après le premier déploiement

Rien de ceci n'a encore été fait : le projet n'a pas été déployé publiquement au moment où ces lignes sont écrites. Sur l'adresse publique, vérifiez au minimum que :

1. les en-têtes de sécurité sont servis sur toutes les routes : `/`, une adresse de salle `/r/<roomId>` (servie par le repli vers `index.html`), `/api/health`, et une requête `/ws/` refusée ;
2. `GET /api/health` répond `{"status":"ok"}` ;
3. une demande de passage en WebSocket venue d'un `Origin` étranger est refusée avec 403 ;
4. un parcours complet fonctionne dans deux onglets : créer une salle, échanger des messages, ouvrir la vue serveur ;
5. la page « Données et confidentialité » affiche la ligne de contact ;
6. la WebSocket se connecte dans Safari aussi bien que dans Chromium et Firefox.
