---
title: Exploitation
description: Ce qu'il faut surveiller une fois l'app en ligne, comment distinguer un quota d'une panne, ce que voient les visiteurs dans chaque cas, et comment modifier le projet sans le casser.
---

Une fois déployée, l'app tourne toute seule. Il n'y a ni base à sauvegarder, ni secret à renouveler, ni tâche planifiée. Ce qui peut arriver tient en trois cas : le quota quotidien est atteint, le relais est injoignable, ou une salle a expiré.

## Quoi vérifier en premier

Une seule requête dit si le relais est en service :

```bash
curl https://<your-address>/api/health
```

| Réponse                                            | Sens                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 200 `{"status":"ok"}`                              | Le Worker tourne et le relais lui a répondu.                                                                    |
| 503 `{"status":"quota-exceeded"}`                  | Un quota quotidien gratuit est épuisé. La réponse porte `Retry-After`, en secondes jusqu'au prochain 00:00 UTC. |
| 503 `{"status":"unavailable"}`                     | Le relais n'a pas répondu au Worker, pour une raison que celui-ci n'a pas su identifier.                        |
| Une page d'erreur de l'hébergeur avec le code 1027 | La limite quotidienne de requêtes Worker du compte est atteinte. Le Worker ne s'exécute plus du tout.           |

Chaque appel coûte une requête Durable Object du quota quotidien. Ne l'interrogez pas en boucle ; la page elle-même ne le fait qu'après une connexion échouée.

## Journaux

Il n'y a pas d'alertes. Ce qui existe, c'est le journal du Worker, conservé par l'hébergeur (`observability.logs` dans `wrangler.jsonc`). Chaque ligne est un objet JSON avec un niveau, un nom d'événement et quelques champs non sensibles.

| Événement                      | Niveau | Sens                                                                                                                                                                      |
| ------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quota_exceeded`               | warn   | Un quota quotidien gratuit a arrêté le relais ; `stage` ou `route` dit où.                                                                                                |
| `relay_call_failed`            | error  | Le Worker n'a pas pu appeler le relais, pour une autre raison qu'un quota.                                                                                                |
| `frame_rejected`               | warn   | Une trame a été refusée ; `code` est le code d'erreur renvoyé.                                                                                                            |
| `frame_failed`                 | error  | Le relais a échoué en traitant une trame ; `frameType` et `errorName` disent laquelle.                                                                                    |
| `connection_refused`           | warn   | Une connexion a été refusée : trop de connexions ouvertes, ou trop de nouvelles dans la fenêtre.                                                                          |
| `connections_closed`           | info   | Des connexions qui ne se sont pas authentifiées à temps ont été fermées ; `count` dit combien.                                                                            |
| `socket_error`                 | warn   | Une socket a échoué.                                                                                                                                                      |
| `room_purged`                  | info   | Une salle a été purgée.                                                                                                                                                   |
| `purge_failed`, `alarm_failed` | error  | Une purge ou le traitement d'une alarme a échoué. La purge est retentée à la prochaine entrée dans la salle, et une alarme en échec est reprogrammée une heure plus tard. |

Une ligne de journal ne contient jamais de pseudo, de clé, de contenu d'enveloppe, d'identifiant de salle ni d'adresse réseau. Le journal automatique par requête et les traces sont désactivés exprès : laissez-les ainsi, car l'adresse d'une salle est ce qui y donne accès.

Un flux continu de `frame_rejected` avec `RATE_LIMITED`, ou de `connection_refused`, est le signe d'un client qui inonde une salle.

## Quand le quota quotidien est atteint

L'offre gratuite a des quotas quotidiens qui repartent de zéro à 00:00 UTC.

**Ce que voient les visiteurs.** L'état de la connexion dit que le relais gratuit a épuisé son quota du jour et donne l'heure à laquelle la démo reprend, en heure locale. Les messages déjà dans l'onglet y restent. La page cesse de se reconnecter, attend la remise à zéro, et revient d'elle-même environ une minute après.

**Que faire.** Rien n'est cassé : attendez la remise à zéro. Si cela arrive souvent, cherchez une inondation dans les journaux avant de relever une limite.

**Fiabilité du diagnostic.** La page ne dit « quota » que sur un signal reconnu : le corps du contrôle de santé du Worker, ou la page d'erreur de l'hébergeur identifiée par son code. Le libellé de l'erreur sous-jacente de l'hébergeur n'est pas documenté ; s'il diffère de ce que le code attend, le visiteur lit à la place le message générique ci-dessous. Un quota n'est jamais annoncé à tort.

## Quand le relais est injoignable

**Ce que voient les visiteurs.** « Le relais est injoignable. » La page réessaie d'elle-même avec un délai croissant, huit fois en deux minutes environ, puis se met en pause. Elle réessaie quand le visiteur le demande, quand l'onglet revient au premier plan ou quand le réseau revient.

**Que faire.**

1. Appelez `/api/health` comme ci-dessus.
2. S'il répond `ok`, le relais va bien : le problème est entre le visiteur et l'hébergeur.
3. S'il répond `unavailable`, cherchez dans les journaux `relay_call_failed`, `frame_failed` ou `purge_failed`.
4. Si rien ne répond, vérifiez l'état de l'hébergeur et le dernier déploiement.

## Les salles et leurs données

- Une salle et tout ce qu'elle contient sont effacés 24 heures après la dernière activité d'un participant authentifié. Les visiteurs qui reviennent ensuite voient « Salle expirée » et peuvent en créer une nouvelle.
- Un message qui attend un destinataire hors ligne est gardé jusqu'à ce que ce destinataire en accuse réception, ou jusqu'à la purge de la salle, selon ce qui arrive en premier.
- Le relais ne détient jamais rien qui demande une sauvegarde : seulement des clés publiques et du texte chiffré destinés à disparaître.
- Ce que détient le navigateur d'un visiteur (clés privées, historique) est hors de portée de l'exploitant. Un visiteur l'efface avec « Quitter la salle » ou en effaçant les données du site.

Une salle accueille trois participants au plus. Un quatrième visiteur voit « Salle pleine » et est invité à créer une autre salle.

## Modifier sans casser

| Si vous modifiez…                                                                      | Alors…                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Une valeur de `src/shared/limits.ts`                                                   | La page et le relais la partagent : les deux suivent. Déployez-les ensemble, ce que fait un déploiement normal. Lisez d'abord le commentaire de la constante : plusieurs valeurs sont dimensionnées d'après un quota ou d'après une autre constante.                                                |
| Les en-têtes de sécurité                                                               | Modifiez `src/shared/security-headers.ts` **et** `public/_headers`. Un test échoue quand ils diffèrent.                                                                                                                                                                                             |
| `wrangler.jsonc`                                                                       | Lancez `npm run types:worker`. Laissez le journal par requête et les traces désactivés.                                                                                                                                                                                                             |
| Le `name` du Worker                                                                    | L'adresse publique change.                                                                                                                                                                                                                                                                          |
| Les tables du relais                                                                   | Une salle vit 24 heures au plus, et le schéma est créé avec `IF NOT EXISTS` : une définition de table modifiée ne s'applique pas à une salle qui existe déjà.                                                                                                                                       |
| Les magasins de la base du navigateur                                                  | Augmentez `KEYSTORE_DATABASE_VERSION` et complétez la fonction de mise à niveau, qui n'ajoute que ce qui manque.                                                                                                                                                                                    |
| Quoi que ce soit dans `src/protocol/`, une étiquette de dérivation ou un format réseau | Deux onglets doivent utiliser les mêmes valeurs, et les vecteurs de test publiés changent. Régénérez-les délibérément, comme le décrit `test-vectors/README.md`, et relisez le diff.                                                                                                                |
| Un texte de l'interface                                                                | Modifiez les deux dictionnaires. Une clé absente de l'un d'eux ne compile pas.                                                                                                                                                                                                                      |
| Le nom du projet                                                                       | Il apparaît dans les étiquettes de dérivation, les clés de stockage et le nom du Worker. Renommer coûte peu avant le premier déploiement et cher après : les vecteurs de test sont à régénérer, ce que les navigateurs ont stocké sous les anciennes clés ne se retrouve plus, et l'adresse change. |

Avant tout déploiement, lancez `npm run lint`, `npm run typecheck`, `npm test` et `npm run test:e2e`.

## Tenir cette documentation à jour

- Les guides sont des fichiers Markdown sous `documentation/src/content/docs/en/`, chacun traduit sous `fr/` avec le même nom de fichier. Modifiez d'abord la page anglaise, puis la française. `documentation/glossary.md` fixe les termes français.
- La référence d'API est générée à partir des commentaires TSDoc du code. Si une page de référence est fausse, corrigez le commentaire.
- `npm run build` dans `documentation/` échoue sur un lien interne cassé. `npm run check:translations` liste les pages anglaises qui n'ont pas d'équivalent français.
