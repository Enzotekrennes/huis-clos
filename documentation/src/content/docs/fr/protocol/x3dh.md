---
title: X3DH
description: Comment deux onglets conviennent d'un secret partagé à travers le relais, même quand l'un d'eux est hors ligne, et ce que cette implémentation change par rapport à la spécification.
---

X3DH (Extended Triple Diffie-Hellman) permet à Alice d'ouvrir une conversation avec Bob alors que Bob est hors ligne. Bob publie des clés publiques à l'avance ; Alice les combine avec ses propres clés et obtient un secret que Bob saura calculer lui aussi, à partir de l'en-tête de son premier message.

Le code est dans `src/protocol/x3dh/`. Il suit la révision 1 de la [spécification X3DH](https://signal.org/docs/specifications/x3dh/), avec les écarts listés à la fin de cette page.

## Ce que publie chaque onglet

Quand un onglet entre dans une salle, il génère ses clés sur place et envoie les moitiés publiques au relais.

| Clé                       | Type    | Rôle                                                                                                                          |
| ------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Clé d'identité (IK)       | Ed25519 | Clé de long terme de l'identité de l'onglet. Signe la pré-clé signée ; convertie en X25519 pour deux des échanges.            |
| Pré-clé signée (SPK)      | X25519  | Publiée avec sa signature Ed25519 par la clé d'identité, pour que le relais ne puisse pas la remplacer sans que cela se voie. |
| Clés à usage unique (OPK) | X25519  | Une réserve de clés, chacune remise une seule fois.                                                                           |

Les moitiés privées restent dans le navigateur ([`RecipientPrivateKeys`](/fr/reference/protocol/x3dh/interfaces/recipientprivatekeys/)) ; ce qui est envoyé est [`PublishedKeys`](/fr/reference/protocol/x3dh/interfaces/publishedkeys/). Les deux formes sont des types distincts, pour qu'un secret ne puisse pas partir par erreur.

Dans l'app, la pré-clé signée porte toujours l'identifiant 1 et n'est jamais renouvelée. Un onglet publie 10 clés à usage unique et complète la réserve jusqu'à 10 quand elle passe sous 5.

## Alice ouvre la session

Alice demande au relais le **lot de clés** de Bob : sa clé d'identité, sa pré-clé signée avec sa signature, et une clé à usage unique, que le relais supprime en la remettant. Quand la réserve de Bob est vide, le lot n'en contient pas.

[`initiateX3dh`](/fr/reference/protocol/x3dh/functions/initiatex3dh/) exécute alors ces étapes :

1. **Vérifier la signature** de la pré-clé signée de Bob avec la clé d'identité de Bob. En cas d'échec, rien d'autre ne s'exécute : aucune clé n'est tirée, aucun échange n'est calculé (`INVALID_PREKEY_SIGNATURE`).
2. **Tirer une paire de clés éphémère** EK_A (X25519).
3. **Calculer les échanges Diffie-Hellman** :

   | Échange | Clé privée d'Alice                       | Clé publique de Bob                                    |
   | ------- | ---------------------------------------- | ------------------------------------------------------ |
   | DH1     | Clé d'identité IK_A, convertie en X25519 | Pré-clé signée SPK_B                                   |
   | DH2     | Clé éphémère EK_A                        | Clé d'identité IK_B, convertie en X25519               |
   | DH3     | Clé éphémère EK_A                        | Pré-clé signée SPK_B                                   |
   | DH4     | Clé éphémère EK_A                        | Clé à usage unique OPK_B, quand le lot en contient une |

4. **Dériver le secret partagé** SK, 32 octets : HKDF-SHA-256 sur un préfixe constant de 32 octets `0xFF` suivi de DH1, DH2, DH3 et de DH4 s'il existe, avec un sel de 32 octets à zéro et la chaîne `info` [`X3DH_INFO`](/fr/reference/protocol/x3dh/variables/x3dh_info/).
5. **Construire les données associées** AD : la clé publique d'identité d'Alice suivie de celle de Bob, 64 octets. Le Double Ratchet authentifie chaque message par rapport à elles.

Alice obtient SK, AD et un [`InitialHeader`](/fr/reference/protocol/x3dh/interfaces/initialheader/) : sa clé d'identité, sa clé publique éphémère et les identifiants des pré-clés qu'elle a utilisées.

## Bob répond

Le premier message d'Alice porte l'en-tête initial en clair. [`respondX3dh`](/fr/reference/protocol/x3dh/functions/respondx3dh/) calcule les mêmes échanges de l'autre côté, avec les clés privées de Bob et les clés publiques de l'en-tête, et dérive les mêmes SK et AD.

Elle refuse un en-tête qui désigne une pré-clé signée que Bob ne détient pas (`UNKNOWN_SIGNED_PREKEY`) ou une clé à usage unique qu'il ne détient pas (`UNKNOWN_ONE_TIME_PREKEY`) : jamais émise, ou déjà utilisée et supprimée, ce à quoi ressemble le rejeu d'un premier message.

Un en-tête n'est pas authentifié par lui-même : n'importe qui peut en produire un. Ce qui prouve que l'expéditeur détient les clés qu'il annonce, c'est que le premier message se déchiffre avec le secret obtenu. L'app n'adopte donc une nouvelle session que si son premier message se déchiffre, et supprime la clé privée à usage unique dans la même écriture locale que ce message.

Tant que Bob n'a pas répondu, chaque message d'Alice porte de nouveau l'en-tête initial : n'importe lequel peut ouvrir la session si le premier se perd.

## Ce que la signature prouve, et ce qu'elle ne prouve pas

Une signature valide prouve que le lot est cohérent : la pré-clé signée appartient bien à la clé d'identité qui l'accompagne. Elle ne prouve pas à qui est cette clé d'identité. Un relais peut servir un lot complet de son cru, correctement signé. Seule la comparaison des clés d'identité en dehors du relais le détecte : voir [Numéros de sécurité](/fr/protocol/verification/) et [L'intrus](/fr/protocol/intruder/).

## Deux onglets ouvrent en même temps

Si Alice et Bob ouvrent chacun une session avant d'avoir reçu le premier message de l'autre, les deux côtés doivent finir sur la même. La règle : la session ouverte par l'identité dont la clé publique est la plus petite suite d'octets est gardée. Les deux côtés connaissent les deux clés, donc arrivent à la même réponse. Le message qui ouvrait la session perdante est rejeté par le gagnant (`SESSION_SUPERSEDED`), et les messages que le perdant avait chiffrés dans sa propre session sont marqués en échec.

## Sur le réseau

Dans une enveloppe, l'en-tête initial occupe 73 octets : la clé d'identité de l'expéditeur (32), la clé éphémère (32), l'identifiant de la pré-clé signée (4), un drapeau qui dit si une clé à usage unique a servi (1) et son identifiant (4). La disposition d'une enveloppe entière est sur la page [Double Ratchet](/fr/protocol/double-ratchet/#sur-le-réseau).

## Écarts par rapport à la spécification

- **Clés d'identité Ed25519 au lieu de XEdDSA.** La pré-clé signée est signée avec Ed25519, et la clé d'identité est convertie en X25519 pour DH1 et DH2. Voir [Primitives](/fr/protocol/primitives/).
- **Encodage brut des clés.** `Encode(PK)` est la suite des 32 octets bruts de la clé, sans l'octet de type de courbe que la spécification recommande en tête : l'app n'utilise qu'une courbe.
- **Les secrets éphémères sont gardés pour l'affichage.** La spécification efface la clé privée éphémère et les sorties Diffie-Hellman une fois SK calculé. Ici, ils sont copiés dans la trace rendue, que l'interface affiche en mode pédagogique. La trace reste dans la mémoire de l'onglet et n'est jamais enregistrée, mais tant qu'elle s'y trouve, la confidentialité persistante de la spécification ne vaut pas pour cet onglet.
- **Pas de premier texte chiffré dans ce module.** Le module s'arrête à SK, AD et à l'en-tête. Chiffrer le premier message relève du Double Ratchet.
- **La pré-clé signée n'est jamais renouvelée.** Un onglet garde celle qu'il a générée en entrant dans la salle.

Le préfixe de 32 octets `0xFF` existe dans la spécification pour séparer les domaines avec XEdDSA. Il est conservé bien que XEdDSA ne soit pas utilisé, pour rester compatible octet pour octet avec la dérivation de clé spécifiée.
