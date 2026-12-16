---
title: Numéros de sécurité
description: Comment deux correspondants vérifient que le relais a remis à chacun la vraie clé d'identité de l'autre, et ce que signifient les trois statuts de vérification.
---

X3DH prouve qu'un lot de clés est cohérent. Il ne prouve pas à qui il appartient : c'est le relais qui choisit le lot qu'il sert. La seule défense est que les deux personnes comparent, en dehors du relais, les clés d'identité qu'elles détiennent l'une pour l'autre. Un **numéro de sécurité** rend cette comparaison praticable.

## Ce que c'est

Soixante chiffres décimaux, affichés en 12 groupes de 5. Chaque onglet calcule le numéro de son côté, à partir de deux clés publiques d'identité Ed25519 : la sienne, et celle qu'il détient pour le correspondant.

- Les deux onglets détiennent les deux mêmes clés : ils calculent le même numéro.
- Le relais a remis une autre clé à l'un d'eux : les numéros diffèrent.

## Comment il est calculé

[`computeSafetyNumber`](/fr/reference/protocol/fingerprint/functions/computesafetynumber/) fait trois choses :

1. elle range les deux clés de 32 octets par ordre croissant d'octets, pour que le résultat ne dépende pas de qui calcule ;
2. elle dérive 60 octets avec HKDF-SHA-256 sur les deux clés, avec un sel vide et l'étiquette [`SAFETY_NUMBER_LABEL`](/fr/reference/protocol/fingerprint/variables/safety_number_label/) comme `info` ;
3. elle lit chaque suite de 5 octets comme un entier gros-boutiste, le réduit modulo 100 000 et écrit le résultat sur 5 chiffres.

HKDF sert ici de fonction de hachage avec une étiquette intégrée et une sortie de la longueur voulue. Ses entrées sont publiques ; rien dans ce calcul n'est secret.

## Dans l'app

Le panneau de vérification d'une conversation affiche le numéro et deux actions, **Identiques : marquer comme vérifié** et **Ils diffèrent**. Comparer, c'est le travail des visiteurs : côte à côte, de vive voix, ou par tout canal que le relais ne contrôle pas. Un numéro transporté par le relais lui-même ne prouverait rien.

Une conversation a l'un de trois statuts :

| Statut        | Libellé     | Sens                                                                                                |
| ------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| `unverified`  | Non vérifié | Le numéro n'a jamais été confirmé, ou la confirmation a été retirée.                                |
| `verified`    | Vérifié     | Le visiteur a confirmé le numéro de la clé d'identité que la session détient en ce moment.          |
| `key-changed` | Clé changée | Le visiteur avait confirmé un numéro, et la clé d'identité du correspondant a été remplacée depuis. |

Les statuts se distinguent par une icône et un libellé, pas par la seule couleur.

La décision est stockée avec la session, dans le navigateur, avec la clé pour laquelle elle a été prise. Quand une session ultérieure avec le même pseudo arrive sous une autre clé d'identité, le statut devient « Clé changée », une alerte affiche le numéro qui avait été vérifié à côté du nouveau, et le statut reste ainsi d'un rechargement à l'autre, jusqu'à ce que le nouveau numéro soit confirmé ou la vérification retirée.

## Avant le premier message

Un numéro de sécurité a besoin de la clé d'identité du correspondant. Avec une session, la clé est celle avec laquelle la session a été ouverte. Sans session, l'onglet demande au relais quelle clé il annonce pour ce pseudo (`identity.request`), ce qui ne coûte aucune clé à usage unique au correspondant. Deux visiteurs peuvent ainsi comparer leurs numéros avant d'écrire quoi que ce soit. Marquer une conversation comme vérifiée n'est possible qu'une fois la session ouverte, parce que la marque s'attache à la clé d'une session.

## Ce que cela détecte

Si le relais remet à Alice une clé qui n'est pas celle de Bob, le numéro d'Alice est calculé sur sa clé et sur la clé étrangère, et celui de Bob sur sa clé et sur la clé qu'on lui a donnée pour Alice. Les deux numéros ne peuvent pas coïncider : celui qui s'est placé au milieu aurait besoin de la clé privée de Bob pour les faire correspondre. La page [L'intrus](/fr/protocol/intruder/) joue ce scénario pour de vrai.

## Différences avec le numéro de sécurité de Signal

Ce numéro n'imite celui de Signal que dans sa forme.

- **Une seule dérivation pour les deux clés.** Signal hache chaque personne séparément et affiche deux moitiés de 30 chiffres côte à côte. Ici, il n'y a pas de « ma moitié » : un changement de l'une ou l'autre clé change les 60 chiffres.
- **Les clés seulement.** Signal lie chaque moitié à un identifiant de compte. Ici, un pseudo est une étiquette éphémère que le relais distribue : le numéro dit « ces deux clés », pas « ces deux pseudos ».
- **Un seul passage.** Signal itère SHA-512 5 200 fois pour rendre plus coûteuse la recherche d'un numéro ressemblant. Ici, la dérivation s'exécute une fois.
- **Des clés Ed25519.** L'entrée est la clé publique Ed25519 brute que l'app publie, pas une clé Curve25519 précédée d'un octet de type.

La réduction modulo 100 000 d'une valeur de 40 bits est très légèrement biaisée, comme chez Signal. Cela n'aide personne à forger un numéro qui coïncide.
