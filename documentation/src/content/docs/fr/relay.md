---
title: Le relais
description: Les routes du Worker, la poignée de main d'une connexion, les tables d'une salle, le moment où les données sont supprimées et les limites que le relais impose.
---

Le relais est le côté serveur du projet : un Worker Cloudflare (`worker/index.ts`) et une classe de Durable Object, `RoomRelay` (`worker/room-relay.ts`). Il existe une instance de `RoomRelay` par salle, avec sa propre base SQLite. Il utilise l'API WebSocket Hibernation : une salle inactive est évincée de la mémoire et son état survit dans la base et dans l'attachement de chaque connexion.

Pour ce que le relais peut et ne peut pas apprendre, voir [Ce que voit le relais](/fr/protocol/relay-visibility/).

## Routes

Seuls `/api/*` et `/ws/*` atteignent le Worker. Tout autre chemin est servi comme fichier statique sans exécuter de code, et un chemin inconnu reçoit `index.html` : les adresses gérées côté client, comme `/r/<roomId>`, survivent à un rechargement.

| Route                          | Rôle                            | Réponses                                                                                                                                                                                                                                                                                          |
| ------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`              | Dit si le relais est en service | 200 `{"status":"ok"}` ; 503 avec `quota-exceeded` ou `unavailable` ; 405 pour une autre méthode                                                                                                                                                                                                   |
| `GET /ws/<roomId>`             | WebSocket d'une salle           | 101 ; 400 pour un identifiant de salle mal formé ; 405 ; 426 quand ce n'est pas une demande de passage en WebSocket ; 403 pour un `Origin` absent ou étranger ; 429 quand la salle a trop de connexions ouvertes ; 503 avec le corps du contrôle de santé quand le relais ne peut pas être appelé |
| Tout autre chemin sous `/api/` |                                 | 404                                                                                                                                                                                                                                                                                               |

Toute réponse construite par le Worker ou par le relais porte les [en-têtes de sécurité](/fr/architecture/#en-têtes-de-sécurité), refus compris.

### Qui peut se connecter

- **L'en-tête `Origin`** doit être égal à l'origine de la requête, ou les deux doivent être des hôtes de bouclage en développement local. Les navigateurs l'envoient toujours lors d'une poignée de main WebSocket et un script ne peut pas le forger : un autre site ne peut donc pas piloter le relais à travers le navigateur d'un visiteur. Cela n'arrête pas un client qui n'est pas un navigateur, et qui peut envoyer n'importe quel en-tête.
- **L'identifiant de salle** fait 16 octets aléatoires en base64url, soit 22 caractères. Il est tiré dans le navigateur et c'est la seule chose nécessaire pour entrer dans une salle : qui a le lien est dedans.
- **Le défi signé** est ce qui protège un pseudo, comme décrit ci-dessous.

## La poignée de main d'une connexion

1. Le relais accepte la socket et envoie `challenge`, un nonce aléatoire de 32 octets.
2. Le client envoie `hello` avec son pseudo ; le relais répond si ce pseudo est déjà inscrit dans la salle.
3. Le client envoie `register` (première fois) ou `auth` (reconnexion), avec une signature Ed25519 du défi par sa clé d'identité.
4. Le relais répond `registered` ou `authenticated`, livre les enveloppes qui attendaient et diffuse qui est présent.

Le message signé lie un préfixe fixe, l'identifiant de salle, le pseudo et le nonce : une signature ne peut pas être rejouée dans une autre salle ni pour un autre pseudo, et le relais ne peut pas faire signer des octets arbitraires à un client ([`encodeChallengeMessage`](/fr/reference/shared/relay-auth/functions/encodechallengemessage/)).

Il n'y a pas de comptes. Un pseudo est lié à la première clé d'identité qui l'inscrit dans la salle, et cette clé n'est jamais remplacée : une autre clé qui demande le même pseudo reçoit `PSEUDO_TAKEN`. Quand le même pseudo s'authentifie sur une connexion plus récente, l'ancienne est fermée (`SESSION_REPLACED`).

À l'inscription, le relais vérifie aussi la signature de la pré-clé signée. S'inscrire de nouveau avec la même clé n'écrit que ce qui manque à la salle et ne supprime rien.

## Trames

Toute trame est du texte JSON, validé par un schéma Zod partagé par les deux côtés (`src/shared/frames.ts`). Les champs binaires voyagent en base64url sans remplissage. Les trames du client sont strictes : un champ inconnu est refusé. Les trames du relais tolèrent les champs inconnus.

| Trame du client                                  | Effet                                                                             |
| ------------------------------------------------ | --------------------------------------------------------------------------------- |
| `hello`                                          | Demande si un pseudo est inscrit                                                  |
| `register`, `auth`                               | Authentifie la connexion                                                          |
| `prekeys.add`                                    | Ajoute des clés à usage unique à la réserve de l'expéditeur                       |
| `bundle.request`                                 | Obtient le lot de clés d'un participant ; consomme une de ses clés à usage unique |
| `identity.request`                               | Obtient la clé d'identité d'un participant ; ne consomme rien                     |
| `envelope.send`                                  | Stocke une enveloppe pour un participant                                          |
| `envelope.ack`                                   | Accuse réception d'une enveloppe livrée, que le relais supprime                   |
| `serverview.subscribe`, `serverview.unsubscribe` | Démarre ou arrête la vue serveur sur cette connexion                              |

Une trame refusée reçoit en réponse une trame `error` qui porte un code stable ([`RelayErrorCode`](/fr/reference/shared/frames/type-aliases/relayerrorcode/)). La connexion n'est jamais fermée pour une trame invalide.

## Tables

Chaque salle a sa propre base. Toutes les valeurs y sont publiques ; les clés et les signatures sont stockées en texte base64url sans remplissage.

| Table              | Colonnes                                                                                                                | Notes                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `participants`     | `pseudo` (clé), `identity_key`, `signed_prekey_id`, `signed_prekey`, `signed_prekey_signature`, `role`, `registered_at` | `role` vaut `member` ou `intruder` ; la clé d'identité n'est jamais remplacée                                                 |
| `one_time_prekeys` | `pseudo`, `key_id`, `public_key`                                                                                        | Une ligne est supprimée quand sa clé est remise                                                                               |
| `envelopes`        | `seq`, `id`, `sender`, `recipient`, `client_id`, `payload`, `received_at`                                               | Une ligne est supprimée quand le destinataire en accuse réception ; `(sender, client_id)` est unique tant que la ligne existe |
| `room_meta`        | `created_at`, `last_activity_at`, `impersonation_target`                                                                | Une seule ligne                                                                                                               |

Aucune clé privée, aucun texte en clair et aucune adresse réseau n'est stocké.

## Quand les données sont supprimées

- **Une clé à usage unique**, dès qu'elle est remise dans un lot de clés.
- **Une enveloppe**, dès que le participant à qui elle a été livrée en accuse réception. Le relais n'en garde aucune trace, pas même son identifiant.
- **La salle entière**, 24 heures après sa dernière activité ([`ROOM_INACTIVITY_TTL_MS`](/fr/reference/shared/limits/variables/room_inactivity_ttl_ms/)) : toutes les tables sont supprimées et toutes les connexions fermées avec le code 4002.

Ce qui compte comme activité, c'est une trame d'une connexion authentifiée, ou la trame qui en authentifie une. Une connexion qui n'a prouvé aucune identité ne repousse jamais la purge, quoi qu'elle envoie. L'activité est écrite au plus une fois par minute : la purge peut donc être en retard d'autant.

La purge ne repose pas sur la seule alarme :

- une alarme est programmée pour l'échéance, et réarmée si elle se déclenche trop tôt ;
- toute connexion et toute trame qui atteint une salle dont l'échéance est passée la purge d'abord : une salle expirée n'est jamais servie ;
- une alarme dont le traitement a échoué est reprogrammée une heure plus tard.

Une limite demeure : si le quota quotidien de lignes écrites est épuisé, réarmer l'alarme peut échouer aussi. Une salle expirée où personne ne revient garde alors ses données, sans jamais les servir, jusqu'à la prochaine entrée ou jusqu'à ce qu'une alarme ultérieure aboutisse.

## Le délai d'authentification

Une connexion a 30 secondes pour s'authentifier ([`UNAUTHENTICATED_CONNECTION_TTL_MS`](/fr/reference/shared/limits/variables/unauthenticated_connection_ttl_ms/)). Passé ce délai, le relais la ferme avec le code 4005 : des connexions qui ne prouvent jamais d'identité ne peuvent pas occuper les places d'une salle. Trente secondes, c'est deux fois le temps que le client lui-même accorde à une poignée de main.

Le délai est vérifié par un minuteur, de nouveau avant que les connexions ouvertes soient comptées pour un nouvel arrivant, et de nouveau à chaque trame d'une telle connexion. Il borne la durée de ces connexions, pas la fréquence de leur retour.

## Limites

Toutes les valeurs sont des constantes nommées dans `src/shared/limits.ts`, partagées par la page et le relais. Voir la [référence](/fr/reference/shared/limits/) pour le raisonnement derrière chacune.

| Limite                                       | Valeur                                | En cas de dépassement                                |
| -------------------------------------------- | ------------------------------------- | ---------------------------------------------------- |
| Participants par salle                       | 3 (Alice, Bob et l'intrus facultatif) | `ROOM_FULL`                                          |
| Connexions ouvertes par salle                | 12                                    | HTTP 429                                             |
| Nouvelles connexions par salle               | 12 par 10 s                           | Socket fermée avec le code 4004                      |
| Taille d'une trame                           | 16 Kio                                | `FRAME_TOO_LARGE`                                    |
| Trames par connexion                         | 20 par 10 s                           | `RATE_LIMITED`                                       |
| Enveloppes en attente par salle              | 200                                   | `QUEUE_FULL`                                         |
| Clés à usage unique par trame                | 100                                   | `INVALID_FRAME`                                      |
| Clés à usage unique stockées par participant | 100                                   | `PREKEY_LIMIT`                                       |
| Instantanés de la vue serveur par connexion  | 6 par 60 s                            | `SERVER_VIEW_RATE_LIMITED`, avec le délai à attendre |
| Temps pour s'authentifier                    | 30 s                                  | Socket fermée avec le code 4005                      |
| Inactivité avant la purge                    | 24 h                                  | Salle purgée, sockets fermées avec le code 4002      |

Plusieurs de ces valeurs sont dimensionnées d'après les quotas quotidiens gratuits de l'hébergeur. Elles évitent qu'une trame ou une connexion coûte des centaines de lignes encore et encore. Elles ralentissent les abus ; elles ne mettent pas un quota hors d'atteinte : une requête refusée reste une requête, et créer une salle ne coûte rien.

La page règle elle-même son rythme sous les mêmes limites : un client honnête n'est donc pas refusé.

## Codes de fermeture

Le relais utilise des codes de fermeture WebSocket parce que c'est la seule chose qu'un navigateur peut lire quand une connexion est refusée.

| Code | Sens                                                            | Ce que fait la page                                       |
| ---- | --------------------------------------------------------------- | --------------------------------------------------------- |
| 4001 | Le même pseudo s'est authentifié sur une connexion plus récente | S'arrête ; ne se reconnecte pas d'elle-même               |
| 4002 | La salle a été purgée                                           | Affiche « Salle expirée »                                 |
| 4003 | Un quota quotidien gratuit de l'hébergeur est épuisé            | Attend la remise à zéro quotidienne, à 00:00 UTC          |
| 4004 | Trop de nouvelles connexions sur cette salle                    | Attend la fin de la fenêtre, puis se reconnecte           |
| 4005 | La connexion ne s'est pas authentifiée à temps                  | Ouvre une nouvelle connexion si elle veut toujours entrer |

## Quand le quota de l'hébergeur est épuisé

Le relais reconnaît l'erreur d'un quota gratuit épuisé au libellé de son message, que l'hébergeur ne documente pas : la correspondance est une hypothèse. Quand elle tient, le relais ferme la socket avec le code 4003 et le contrôle de santé répond `quota-exceeded` avec un en-tête `Retry-After`. Quand elle ne tient pas, la panne est traitée comme n'importe quelle autre et le visiteur lit un message générique « relais injoignable », jamais un « quota atteint » erroné.

La limite quotidienne de requêtes Worker du compte est un cas différent : le Worker ne s'exécute pas du tout, et l'hébergeur répond avec sa propre page d'erreur, que la page reconnaît à son code d'erreur.
