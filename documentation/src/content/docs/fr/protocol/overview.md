---
title: Le protocole en bref
description: Les deux phases du protocole, X3DH puis le Double Ratchet, qui détient quelle clé, et en quoi cette implémentation diffère de Signal.
---

Deux personnes qui ne se sont jamais parlé conviennent d'un secret à travers un serveur auquel elles ne font pas confiance, puis utilisent ce secret pour donner à chaque message une clé qui lui est propre. La première étape est **X3DH**, la seconde le **Double Ratchet**. Toutes deux viennent des spécifications publiques du protocole Signal.

![Diagramme de séquence à trois colonnes, l'onglet d'Alice, le relais et l'onglet de Bob. Accord de clés : chaque onglet publie ses clés publiques, le relais remet le lot de clés de Bob à Alice, Alice calcule jusqu'à quatre échanges Diffie-Hellman et en dérive le secret partagé SK, et son premier message permet à Bob de calculer le même SK. Messages : chaque clé de message vient d'une clé de chaîne, le relais transmet l'en-tête et le texte chiffré, et une nouvelle clé de cliquet dans un en-tête renouvelle la clé racine et les deux chaînes.](../../../../../../docs/assets/protocol.svg)

## Trois acteurs

| Acteur           | Détient                                                              | Ne détient jamais                                    |
| ---------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| L'onglet d'Alice | Ses clés privées, l'état de la session, le texte en clair            | Les clés privées de Bob                              |
| L'onglet de Bob  | Ses clés privées, l'état de la session, le texte en clair            | Les clés privées d'Alice                             |
| Le relais        | Des clés publiques, des enveloppes chiffrées en attente de livraison | Une clé privée, un secret partagé, un texte en clair |

## Deux phases

1. **Accord de clés (X3DH).** Chaque onglet publie des clés publiques sur le relais. Pour écrire à Bob, Alice récupère ses clés, vérifie une signature, calcule trois ou quatre échanges Diffie-Hellman et en dérive un secret partagé de 32 octets. Son premier message porte ce dont Bob a besoin pour calculer le même secret, même s'il était hors ligne. Voir [X3DH](/fr/protocol/x3dh/).
2. **Messages (Double Ratchet).** Le secret partagé amorce une chaîne de clés. Chaque message est chiffré avec une clé qui ne sert qu'une fois ; chaque changement de tour de parole mélange un nouvel échange Diffie-Hellman aux clés. Voir [Double Ratchet](/fr/protocol/double-ratchet/).

Autour d'elles :

- [Primitives](/fr/protocol/primitives/) : les cinq briques cryptographiques et pourquoi celles-là.
- [Ce que voit le relais](/fr/protocol/relay-visibility/) : le même échange vu du serveur.
- [Numéros de sécurité](/fr/protocol/verification/) : comment deux personnes vérifient que le relais n'a pas échangé une clé.
- [Vol de clé](/fr/protocol/key-theft/) : ce qu'une copie de l'état de la session permet de lire, et ce qu'elle ne permet pas.
- [L'intrus](/fr/protocol/intruder/) : un relais qui remet les mauvaises clés, à la demande.

## Où est le code

Le protocole est une bibliothèque TypeScript sous `src/protocol/`, en cinq couches. Elle est pure et synchrone : ni DOM, ni réseau, ni stockage. Chaque couche s'utilise par son `index.ts`.

| Couche                   | Dossier                        | Référence                                                         |
| ------------------------ | ------------------------------ | ----------------------------------------------------------------- |
| Primitives               | `src/protocol/primitives/`     | [protocol/primitives](/fr/reference/protocol/primitives/)         |
| X3DH                     | `src/protocol/x3dh/`           | [protocol/x3dh](/fr/reference/protocol/x3dh/)                     |
| Double Ratchet           | `src/protocol/double-ratchet/` | [protocol/double-ratchet](/fr/reference/protocol/double-ratchet/) |
| Numéro de sécurité       | `src/protocol/fingerprint/`    | [protocol/fingerprint](/fr/reference/protocol/fingerprint/)       |
| Attaquant par vol d'état | `src/protocol/attacker/`       | [protocol/attacker](/fr/reference/protocol/attacker/)             |

Chaque opération de X3DH et du Double Ratchet rend, avec son résultat, une **trace pédagogique** : la liste des étapes exécutées, avec leurs entrées et leurs sorties. L'interface affiche ces traces en mode pédagogique. Une trace contient des secrets et ne quitte jamais l'onglet.

## Vecteurs de test

Les primitives sont vérifiées contre des vecteurs publiés : RFC 7748 (X25519), RFC 8032 (Ed25519), RFC 5869 (HKDF), RFC 4231 (HMAC) et le brouillon CFRG de XChaCha20-Poly1305.

Les spécifications de Signal ne publient pas de vecteurs de test pour X3DH ni pour le Double Ratchet. Le projet publie donc les siens, dans `test-vectors/` : des fichiers déterministes produits à partir de graines fixes, rejoués par la suite de tests, avec un `README.md` qui décrit chaque champ. Ils figent le comportement de cette implémentation ; ils ne prouvent pas la conformité à Signal.

## Différences avec Signal

Toutes voulues, et chacune expliquée sur sa page :

| Sujet                       | Spécification Signal                                 | Ici                                                            |
| --------------------------- | ---------------------------------------------------- | -------------------------------------------------------------- |
| Clé d'identité              | Clé X25519 qui signe aussi, avec XEdDSA              | Clé Ed25519 qui signe, convertie en X25519 pour Diffie-Hellman |
| Encodage d'une clé publique | Un octet de type, puis la clé                        | Les 32 octets bruts                                            |
| Chiffrement des messages    | AES-256-CBC avec HMAC-SHA-256 recommandé             | XChaCha20-Poly1305, clé et nonce dérivés de la clé de message  |
| En-têtes                    | Chiffrement des en-têtes en option                   | En-têtes en clair, authentifiés                                |
| Secrets éphémères           | Effacés après usage                                  | Copiés dans la trace pédagogique, en mémoire                   |
| Pré-clé signée              | Renouvelée périodiquement                            | Jamais renouvelée                                              |
| Numéro de sécurité          | Une moitié par personne, 5 200 itérations de hachage | Une seule dérivation sur les deux clés, calculée une fois      |
