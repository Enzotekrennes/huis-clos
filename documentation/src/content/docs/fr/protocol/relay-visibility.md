---
title: Ce que voit le relais
description: Ce que le serveur stocke et transmet, ce qu'il ne peut jamais lire, les métadonnées qu'il apprend malgré tout, et comment la vue serveur le prouve.
---

Le relais n'a pas la confiance des participants pour le contenu. Il reste nécessaire : il publie les clés publiques et garde un message jusqu'au retour de son destinataire. Cette page liste ce qui passe par lui.

## Ce qu'il stocke

Une base SQLite par salle, avec quatre tables (voir [Le relais](/fr/relay/#tables) pour les colonnes) :

| Table              | Contenu                                                                                      | Supprimé quand                                  |
| ------------------ | -------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `participants`     | Pseudo, rôle, clé publique d'identité, pré-clé signée avec sa signature, heure d'inscription | La salle est purgée                             |
| `one_time_prekeys` | Clés publiques à usage unique encore inutilisées                                             | La clé est remise à un correspondant            |
| `envelopes`        | Expéditeur, destinataire, contenu opaque, heure d'arrivée                                    | Le destinataire accuse réception de l'enveloppe |
| `room_meta`        | Heure de création, dernière activité, cible de l'intrus s'il y en a un                       | La salle est purgée                             |

Une enveloppe dont on a accusé réception ne laisse aucune trace : le relais supprime la ligne et ne retient même pas son identifiant. Tout le reste disparaît avec la salle, 24 heures après sa dernière activité.

## Ce qu'il ne reçoit jamais

- Une clé privée, quelle qu'elle soit.
- Le secret partagé de X3DH, une clé racine, une clé de chaîne ou une clé de message.
- Le texte d'un message. Un test rejoue une conversation et vérifie que ce que le relais envoie à la vue serveur ne contient jamais le texte en clair, ni aucune autre clé que les clés publiques publiées.

Le relais ne décode jamais le contenu d'une enveloppe : il stocke le texte qu'on lui a donné et le transmet tel quel.

## Ce qu'il apprend quand même

Le chiffrement de bout en bout cache le contenu, pas les métadonnées. Le relais sait :

- quels pseudos sont dans une salle et quand chacun s'est inscrit ;
- qui est connecté en ce moment ;
- qui écrit à qui, quand, et la taille de chaque enveloppe ;
- l'en-tête de chaque message, qui est en clair : la clé publique de cliquet de l'expéditeur et deux compteurs.

Le pseudo est ce que le visiteur a tapé. La page « Données et confidentialité » de l'app lui conseille d'en choisir un qui ne l'identifie pas.

## Adresses réseau et journaux

Le code du relais ne lit ni n'enregistre jamais d'adresse IP. L'hébergeur, qui transporte les connexions, les traite forcément.

Le Worker écrit des lignes de journal structurées, faites de noms d'événements, de codes d'erreur, de noms de classes d'erreur et de comptes. Il ne journalise jamais un pseudo, une clé, un contenu d'enveloppe, un identifiant de salle ou une adresse réseau. Le journal automatique de chaque requête, proposé par l'hébergeur, est désactivé, parce que l'adresse d'une salle (`/ws/<roomId>`) est ce qui y donne accès. Voir [Exploitation](/fr/operations/#journaux).

## La vue serveur montre la réalité

Le panneau **Vue serveur** de l'app n'est pas une simulation. Une connexion qui s'y abonne reçoit :

1. un **instantané** lu dans les tables à cet instant : la ligne de la salle, chaque participant avec ses clés publiques et les identifiants de ses clés à usage unique inutilisées, et les enveloppes en attente ;
2. puis un **événement** pour chaque chose que fait le relais : une inscription, un lot de clés remis, une enveloppe stockée, livrée, puis supprimée après accusé de réception, une connexion ouverte ou fermée, la purge de la salle.

Chaque événement est construit à partir des valeurs que l'action a écrites ou supprimées. Les événements sont envoyés aux abonnés, jamais stockés. Ils portent un numéro de séquence par connexion : la page détecte ainsi un événement manqué et demande un nouvel instantané.

Deux bornes font tenir un instantané dans une seule trame : il liste au plus les 20 enveloppes en attente les plus récentes, avec leur total réel, et montre les 256 premiers caractères base64url de chaque contenu, avec sa taille réelle. Le panneau abrège encore pour l'affichage.

La vue serveur est ouverte à tout participant authentifié de la salle, intrus compris. Cela fait partie de la démonstration, et c'est pourquoi la page « Données et confidentialité » prévient les visiteurs que les autres participants voient leur pseudo, leurs clés publiques et leurs enveloppes en attente.

## Ce que pourrait faire un relais malveillant

Rien de ce qui précède n'empêche le relais de mentir sur les clés. Il peut remettre à Alice un lot de clés qui n'est pas celui de Bob. X3DH ne le détecte pas ; la comparaison des [numéros de sécurité](/fr/protocol/verification/), si. L'app permet de le voir se produire : voir [L'intrus](/fr/protocol/intruder/).

Le relais peut aussi perdre, retarder, réordonner ou rejouer des enveloppes. Le Double Ratchet tolère la perte et le désordre et rejette les rejeux ; il ne peut pas faire arriver un message perdu.
