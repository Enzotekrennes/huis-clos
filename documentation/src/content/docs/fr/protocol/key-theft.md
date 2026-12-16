---
title: Vol de clé
description: Ce que peut lire un attaquant qui détient une copie de l'état de la session, avant et après le vol, et pourquoi la réponse vient de vraies tentatives de déchiffrement.
---

Le Double Ratchet fait deux promesses à propos d'un état de session volé :

- la **confidentialité persistante** : les clés des messages passés ont été effacées, donc le voleur ne peut pas lire ce qui a été échangé avant ;
- la **récupération après compromission** : une fois que les deux côtés ont renouvelé leurs clés de cliquet, le voleur est de nouveau dehors.

L'app permet de vérifier les deux sur votre propre conversation, avec **Simuler un vol de clé**.

## Ce qui est copié

Au clic, l'onglet copie l'état sérialisé du Double Ratchet qu'il détient pour un correspondant : la clé racine, les clés de chaîne, la clé privée de cliquet, les clés de messages mises de côté pour les messages en retard. La copie est remise à un attaquant simulé qui vit dans la mémoire de l'onglet.

:::caution[Un vrai vol livre davantage]
La simulation ne copie que l'état de la session. Quelqu'un qui vole réellement l'appareil obtient aussi les clés d'identité et l'historique en clair que le navigateur enregistre. Voir [Modèle de menace et limites connues](/fr/threat-model/).
:::

## L'attaquant

L'attaquant est **passif**. Il voit toutes les enveloppes sur le réseau, avant et après le vol, et essaie de déchiffrer chacune avec ce qu'il a volé. Il n'envoie ni n'altère jamais rien.

Rien n'est décidé par une règle. Un message compte comme lu seulement quand un déchiffrement AEAD par l'attaquant a réellement réussi. Le code est dans `src/protocol/attacker/` :

- [`stealState`](/fr/reference/protocol/attacker/functions/stealstate/) construit l'attaquant à partir de l'état sérialisé ;
- [`tryToRead`](/fr/reference/protocol/attacker/functions/trytoread/) lui fait tenter un message et rend le résultat avec une trace pas à pas.

Comment l'état volé est utilisé :

- **Les messages adressés à la victime** sont passés au vrai `decrypt` sur une copie de l'état volé, qui avance exactement comme le ferait celui de la victime, pas du cliquet Diffie-Hellman compris.
- **Les messages envoyés par la victime** sous la clé de cliquet qu'elle avait au moment du vol sont déchiffrés en faisant avancer la chaîne d'envoi volée, comme le fait le correspondant de la victime.

Contrairement à un correspondant légitime, l'attaquant n'efface rien : il garde chaque clé de message qu'il dérive.

## Ce qu'on observe

Chaque message de la conversation reçoit un verdict, affiché avec un libellé et une icône.

| Message                                                         | Verdict   | Pourquoi                                                                                                                                   |
| --------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Échangé avant le vol                                            | Illisible | Sa clé a été utilisée et effacée avant la copie (`MESSAGE_KEY_ERASED`), ou toute sa chaîne était déjà close (`CHAIN_CLOSED_BEFORE_THEFT`). |
| Envoyé par la victime après le vol, sous la même clé de cliquet | Lisible   | La clé de chaîne d'envoi volée donne les clés qui suivent.                                                                                 |
| Reçu par la victime après le vol                                | Lisible   | La copie détient la clé privée de cliquet de la victime et suit les chaînes du correspondant comme le fait la victime.                     |
| Envoyé par la victime sous une **nouvelle** clé de cliquet      | Illisible | Cette paire de clés a été tirée après le vol ; la copie ne la contient pas (`RATCHET_KEY_AFTER_THEFT`).                                    |
| Envoyé par le correspondant une fois ce message reçu            | Illisible | Sa nouvelle chaîne dépend de la nouvelle clé de la victime. À partir d'ici, l'attaquant ne lit plus rien, dans aucun sens.                 |

L'interface marque les deux messages où la session se rétablit : le premier que la victime envoie sous une nouvelle clé de cliquet, et le premier que le correspondant envoie après l'avoir reçu. Un message que le correspondant a envoyé entre les deux reste lisible.

Les messages en retard comptent aussi. Une clé qui avait été mise de côté avant le vol fait partie de l'état volé : le message qu'elle attendait est lisible quand il finit par arriver.

## Ce que les verdicts signifient exactement

| Verdict         | Sens                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `readable`      | Un déchiffrement AEAD par l'attaquant a réussi et a donné un texte, que l'interface affiche.                                                            |
| `unreadable`    | L'attaquant a réellement essayé et échoué, ou aucune des clés volées ne s'applique. La raison est typée.                                                |
| `not-evaluated` | Il n'y a rien à tenter, par exemple une enveloppe que le moteur avait rejetée et dont il n'a gardé aucun octet. Compté à part, ni lisible ni illisible. |

Sous un message, la tentative de l'attaquant se déplie pas à pas : quelle clé volée il a utilisée, quelles dérivations il a faites, où il s'est arrêté.

## Limites de la simulation

- Elle vit en mémoire. Recharger l'onglet y met fin, et rien d'elle n'est stocké ni envoyé.
- Elle ne touche jamais à la vraie session : elle travaille sur une copie.
- Elle applique les mêmes bornes qu'un correspondant légitime : un message en avance de plus de `MAX_SKIP` messages dans sa chaîne n'est pas tenté tant que ceux qui le précèdent n'ont pas été montrés.
- Si la session est remplacée par une nouvelle pendant la simulation, celle-ci continue contre la copie de l'ancienne, et les messages de la nouvelle sont illisibles pour l'attaquant.
- Une trace pédagogique affichée dans le même onglet garde encore les anciennes clés en mémoire. La simulation de vol ne copie pas les traces, seulement l'état de la session.
