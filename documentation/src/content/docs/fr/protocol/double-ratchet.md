---
title: Double Ratchet
description: Comment chaque message reçoit sa propre clé, comment les clés se renouvellent à chaque changement de tour de parole, et comment sont traités les messages perdus, en retard ou rejoués.
---

Une fois que X3DH a donné le même secret aux deux onglets, le Double Ratchet prend la suite. Il combine deux mécanismes :

- un **cliquet symétrique** : chaque message fait avancer d'un cran une chaîne de clés, et un cran ne se défait pas ;
- un **cliquet Diffie-Hellman** : chaque changement de tour de parole mélange un nouvel échange de clés aux chaînes.

Le code est dans `src/protocol/double-ratchet/`. Il suit le pseudo-code de la [spécification du Double Ratchet](https://signal.org/docs/specifications/doubleratchet/), sans chiffrement des en-têtes.

## L'état de la session

Chaque côté garde un [`RatchetState`](/fr/reference/protocol/double-ratchet/interfaces/ratchetstate/) :

| Champ                                            | Nom dans la spécification | Contenu                                                             |
| ------------------------------------------------ | ------------------------- | ------------------------------------------------------------------- |
| `dhSelf`                                         | DHs                       | Paire de clés de cliquet locale (X25519)                            |
| `dhRemotePublicKey`                              | DHr                       | Clé publique de cliquet du correspondant                            |
| `rootKey`                                        | RK                        | Clé racine                                                          |
| `sendingChainKey`, `receivingChainKey`           | CKs, CKr                  | Clés de chaîne                                                      |
| `sendingMessageNumber`, `receivingMessageNumber` | Ns, Nr                    | Compteurs de messages des chaînes courantes                         |
| `previousSendingChainLength`                     | PN                        | Longueur de la chaîne d'envoi précédente                            |
| `skippedMessageKeys`                             | MKSKIPPED                 | Clés mises de côté pour les messages qui ne sont pas encore arrivés |

L'état n'est jamais modifié. [`encrypt`](/fr/reference/protocol/double-ratchet/functions/encrypt/) et [`decrypt`](/fr/reference/protocol/double-ratchet/functions/decrypt/) prennent un état et en rendent un nouveau. Un déchiffrement qui échoue lève une erreur et ne rend rien : l'appelant garde simplement l'état qu'il avait.

## Partir de X3DH

- L'initiateur ([`initInitiator`](/fr/reference/protocol/double-ratchet/functions/initinitiator/)) tire sa première paire de clés de cliquet, calcule un échange Diffie-Hellman avec la **pré-clé signée** du correspondant, qui lui sert de première clé de cliquet, et en dérive sa première chaîne d'envoi. Il peut chiffrer tout de suite.
- Le destinataire ([`initResponder`](/fr/reference/protocol/double-ratchet/functions/initresponder/)) part de sa paire de pré-clé signée comme clé de cliquet et du secret X3DH comme clé racine. Il ne peut pas chiffrer avant d'avoir déchiffré un premier message (`SENDING_CHAIN_NOT_READY`).

## Les trois dérivations

| Nom                 | Entrée                            | Fonction                                         | Sortie                                      |
| ------------------- | --------------------------------- | ------------------------------------------------ | ------------------------------------------- |
| KDF_RK              | Clé racine, sortie Diffie-Hellman | HKDF-SHA-256, la clé racine comme sel, 64 octets | Nouvelle clé racine, nouvelle clé de chaîne |
| KDF_CK              | Clé de chaîne                     | HMAC-SHA-256 sur `0x01` et sur `0x02`            | Clé de message, clé de chaîne suivante      |
| Clés de chiffrement | Clé de message                    | HKDF-SHA-256, sel à zéro, 56 octets              | Clé XChaCha20-Poly1305 (32) et nonce (24)   |

Chaque usage de HKDF a sa propre étiquette `info` : une même entrée ne donne jamais la même sortie à deux endroits.

## Envoyer un message

1. KDF_CK transforme la clé de chaîne d'envoi en une clé de message et la clé de chaîne suivante. L'état ne garde que la suivante.
2. L'en-tête est construit : la clé publique de cliquet locale, PN et le numéro du message N.
3. La clé de message donne la clé de chiffrement et le nonce.
4. Le texte en clair est chiffré. Les données associées sont l'AD de X3DH suivies des 40 octets encodés de l'en-tête : l'en-tête et les deux clés d'identité sont donc authentifiés avec le texte chiffré.

L'envoi ne tire aucun aléa : les nouvelles clés de cliquet sont générées à la réception.

## Recevoir un message

[`decrypt`](/fr/reference/protocol/double-ratchet/functions/decrypt/) regarde l'en-tête et prend l'un de trois chemins.

- **La clé avait été mise de côté.** Une clé gardée pour cette clé de cliquet et ce numéro de message est utilisée, puis retirée.
- **L'en-tête montre une nouvelle clé de cliquet.** C'est le pas du cliquet Diffie-Hellman :
  1. les clés des messages encore manquants de la chaîne précédente (jusqu'à PN) sont mises de côté ;
  2. un échange Diffie-Hellman entre la clé de cliquet locale et la nouvelle clé distante passe par KDF_RK et donne la nouvelle chaîne de réception ;
  3. une nouvelle paire de clés de cliquet locale est tirée ;
  4. un second échange, avec la nouvelle paire, passe par KDF_RK et donne la prochaine chaîne d'envoi.
- **Même clé de cliquet.** La chaîne de réception avance jusqu'au numéro du message, en mettant de côté les clés des messages qu'elle saute.

Puis la clé de message déchiffre le texte chiffré. Rien n'est validé si l'authentification échoue.

## Messages perdus, en retard ou rejoués

- **Dans le désordre.** Un message qui arrive après un message plus récent est déchiffré avec la clé qui avait été mise de côté pour lui.
- **Perdu.** Une clé mise de côté pour un message qui n'arrive jamais reste dans l'état.
- **Bornes.** Un message peut forcer à sauter au plus [`MAX_SKIP`](/fr/reference/protocol/double-ratchet/variables/max_skip/) clés (1 000) dans une chaîne, sinon il est refusé (`TOO_MANY_SKIPPED_MESSAGES`) : un en-tête forgé ne peut pas déclencher un travail sans borne. Une session garde au plus [`MAX_SKIPPED_MESSAGE_KEYS`](/fr/reference/protocol/double-ratchet/variables/max_skipped_message_keys/) clés (2 000), toutes chaînes confondues ; au-delà, les plus anciennes sont supprimées en premier.
- **Rejoué.** Un numéro de message déjà consommé dans la chaîne courante est refusé avant toute dérivation (`DUPLICATE_MESSAGE`). Un rejeu venu d'une chaîne close échoue à l'authentification (`AUTHENTICATION_FAILED`).
- **Altéré.** Toute modification du texte chiffré, de l'en-tête ou des données associées fait échouer l'authentification. Le message est écarté et la session continue de fonctionner.

Ces propriétés sont couvertes par des tests de propriétés (désordre, perte, rejeu, altération) et par les vecteurs publiés.

## Pourquoi des clés volées cessent de servir

Une clé de chaîne donne les clés qui la suivent, jamais celles qui la précèdent : une clé de message utilisée puis effacée ne peut pas être recalculée. Et chaque pas du cliquet Diffie-Hellman dépend d'une clé privée tirée après le précédent. La page [Vol de clé](/fr/protocol/key-theft/) montre les deux effets sur une vraie copie de l'état.

## Sur le réseau

L'en-tête voyage en clair, en 40 octets : la clé publique de cliquet (32), PN (4, non signé, gros-boutiste) et N (4, non signé, gros-boutiste). Voir [`encodeHeader`](/fr/reference/protocol/double-ratchet/functions/encodeheader/).

Ce qu'un onglet confie au relais est un **contenu d'enveloppe**, une suite d'octets en base64url sans remplissage :

| Taille     | Champ                                                                |
| ---------- | -------------------------------------------------------------------- |
| 1          | Version du format                                                    |
| 1          | Type : `0x01` initial, `0x02` normal                                 |
| 73         | En-tête initial X3DH, dans les messages initiaux seulement           |
| 40         | En-tête du Double Ratchet                                            |
| 16 ou plus | Texte chiffré suivi de son étiquette d'authentification de 16 octets |

Tout y est public : des clés que le relais connaît déjà, des compteurs et du texte chiffré.

Le texte en clair qui est chiffré a lui-même une structure : un octet de version, l'heure d'envoi (8 octets, millisecondes Unix) et le texte en UTF-8, de 8 Kio au plus. L'heure d'envoi permet au destinataire d'afficher les messages dans l'ordre où ils ont été écrits quand le réseau les livre dans le désordre. C'est ce que déclare l'expéditeur : l'app ne garde jamais une heure en avance de plus de cinq minutes sur l'horloge locale ([`MAX_CLOCK_LEAD_MS`](/fr/reference/features/conversation/variables/max_clock_lead_ms/)).

## Stocker l'état

[`serializeState`](/fr/reference/protocol/double-ratchet/functions/serializestate/) écrit un état en JSON canonique, avec les champs binaires en hexadécimal : un état a exactement un texte. [`deserializeState`](/fr/reference/protocol/double-ratchet/functions/deserializestate/) refuse tout ce qui n'est pas exactement sous cette forme ou qui est incohérent. Le texte contient tous les secrets de la session et reste dans le navigateur.

## Écarts par rapport à la spécification

- **Pas de chiffrement des en-têtes.** Les en-têtes sont envoyés en clair et authentifiés. Le relais peut donc lire, dans chaque enveloppe, la clé publique de cliquet de l'expéditeur et les deux compteurs.
- **XChaCha20-Poly1305** au lieu de l'AES-256-CBC avec HMAC-SHA-256 recommandé. Voir [Primitives](/fr/protocol/primitives/).
- **Les rejeux sont nommés.** Le déroulement de la spécification dériverait une clé puis échouerait à l'authentification ; ici, un numéro de message déjà consommé est refusé d'abord, avec une raison que l'interface peut expliquer. Le résultat est le même : le message est écarté et l'état est inchangé.
- **Les traces gardent des secrets en mémoire.** Comme pour X3DH, chaque opération rend une trace pédagogique qui contient les clés utilisées. L'interface la garde en mémoire pour l'afficher ; seule sa partie publique est stockée.
