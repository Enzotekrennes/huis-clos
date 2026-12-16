---
title: L'intrus
description: Comment la démo met en scène un relais qui remet les mauvaises clés, ce que l'intrus peut alors lire, et pourquoi les numéros de sécurité le révèlent.
---

Un relais qui ne fait que transmettre du texte chiffré ne peut pas lire les messages. Un relais qui ment sur les **clés** peut faire en sorte que quelqu'un d'autre les lise. L'app met en scène exactement cela, ouvertement, pour qu'on puisse le regarder et voir ce qui le détecte.

## Le scénario

Un troisième onglet entre dans la salle avec le rôle d'**intrus** et désigne le participant qu'il imite, sa **cible**. À partir de cet instant, le relais de cette salle est en **mode malveillant** :

- quand un autre participant demande le lot de clés ou la clé d'identité de la cible, le relais répond avec ceux de l'intrus, sous le pseudo de la cible ;
- les enveloppes que les autres participants adressent à la cible sont livrées à l'intrus à la place. La cible n'en reçoit aucune.

Ainsi, si Alice ouvre une conversation avec Bob après qu'un intrus a pris Bob pour cible, elle exécute X3DH avec les clés de l'intrus. Ses messages vont à l'intrus, qui les déchiffre. Bob ne reçoit rien.

Dans l'interface, le rôle se trouve sous **Rôle avancé : l'intrus**, sur le formulaire d'entrée.

## C'est annoncé, pas caché

C'est une démonstration, pas une attaque contre les visiteurs :

- chaque participant voit un bandeau disant qu'un intrus est dans la salle ;
- la vue serveur montre le mode, et signale chaque lot de clés échangé, chaque clé d'identité échangée et chaque enveloppe détournée au moment où cela se produit ;
- le mode est écrit dans les tables de la salle elle-même.

## Comment c'est construit

Le relais ne détient toujours aucune clé privée et ne déchiffre rien. L'intrus est un participant comme les autres : la même page, le même moteur, ses propres clés. Deux choses seulement diffèrent.

1. **Son inscription.** La trame `register` porte un champ facultatif, `intruder: { target }`. Le relais enregistre le rôle `intruder` sur le participant et la cible dans la ligne de la salle.
2. **Une règle dans le relais**, [`actualCounterpart`](/fr/reference/shared/impersonation/functions/actualcounterpart/) : quand un participant en désigne un autre, pour obtenir ses clés ou lui envoyer une enveloppe, le relais utilise l'intrus à la place de la cible, pour tout le monde sauf pour l'intrus lui-même.

Conséquences de cette règle :

- Les demandes de l'intrus lui-même sont laissées telles quelles. Il obtient le vrai lot de clés de sa cible et peut lui écrire comme un correspondant ordinaire.
- Une enveloppe garde, dans la table, le destinataire que son expéditeur a désigné. Le détournement se décide à la livraison, et seul le participant à qui une enveloppe est livrée peut en accuser réception.
- Les enveloppes qui attendaient déjà la cible quand l'intrus s'est inscrit lui sont remises. Pour une session ouverte avant son arrivée, il n'a aucune clé : son onglet les liste comme des enveloppes rejetées.

Les limites que le relais impose :

| Règle                                                                   | Refus                      |
| ----------------------------------------------------------------------- | -------------------------- |
| Une salle a au plus un intrus                                           | `INTRUDER_ALREADY_PRESENT` |
| La cible doit déjà être inscrite, et ne peut pas être l'intrus lui-même | `INVALID_INTRUDER_TARGET`  |
| Un rôle, et une cible, ne changent jamais une fois enregistrés          | `ROLE_MISMATCH`            |
| L'intrus compte parmi les trois participants d'une salle                | `ROOM_FULL`                |

Le mode ne se désactive pas. Il dure jusqu'à la purge de la salle.

## Ce qui le révèle

Les numéros de sécurité. Alice calcule le sien sur sa propre clé et sur la clé qu'on lui a donnée pour Bob, qui est celle de l'intrus. Bob calcule le sien sur sa propre clé et sur la vraie clé d'Alice. Les deux numéros diffèrent, et ceux de l'intrus ne coïncident avec ceux de personne.

Ce que la cible envoie elle-même n'est pas détourné. Quand Bob écrit à Alice, son message ouvre une session sous sa vraie clé d'identité, qui remplace celle qu'Alice avait ouverte avec les clés de l'intrus. Sa conversation montre alors que la clé d'identité de Bob a changé ; si elle l'avait marquée comme vérifiée sans vraiment comparer, elle passe à « Clé changée » avec une alerte, et le numéro qu'elle voit désormais est le bon. Voir [Numéros de sécurité](/fr/protocol/verification/).

## Ce que cette démo n'est pas

Ce n'est pas une interception transparente. Un véritable attaquant dans cette position déchiffrerait chaque message et le rechiffrerait pour le vrai destinataire, de sorte que les deux côtés continuent à se parler sans rien remarquer d'autre que les numéros de sécurité. Ici, l'intrus lit et la cible ne reçoit rien. Cela garde le relais sans aucune clé privée et réutilise le client normal tel quel, au prix d'un scénario plus facile à remarquer qu'un vrai.
