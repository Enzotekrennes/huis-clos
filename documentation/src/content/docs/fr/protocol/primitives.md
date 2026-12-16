---
title: Primitives
description: Les briques cryptographiques utilisées par le protocole, la bibliothèque qui les fournit et les raisons de chaque choix.
---

Rien de cryptographique n'est fait maison. La couche la plus basse, `src/protocol/primitives/`, est un ensemble de surcouches fines, typées et synchrones au-dessus des bibliothèques [noble](https://paulmillr.com/noble/) (`@noble/curves`, `@noble/hashes`, `@noble/ciphers`). En dehors de cette couche, un seul fichier livré importe noble directement : le relais (`worker/room-relay.ts`), qui vérifie les signatures Ed25519 avec `@noble/curves`.

## Ce qui est utilisé, et pour quoi

| Besoin                  | Primitive               | Fonction                                                                                                                                                 | Utilisé par                                                            |
| ----------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Diffie-Hellman          | X25519 (RFC 7748)       | [`x25519DiffieHellman`](/fr/reference/protocol/primitives/functions/x25519diffiehellman/)                                                                | X3DH, le cliquet Diffie-Hellman                                        |
| Signature               | Ed25519 (RFC 8032)      | [`ed25519Sign`](/fr/reference/protocol/primitives/functions/ed25519sign/), [`ed25519Verify`](/fr/reference/protocol/primitives/functions/ed25519verify/) | Pré-clé signée, défi du relais                                         |
| Dérivation de clés      | HKDF-SHA-256 (RFC 5869) | [`hkdfSha256`](/fr/reference/protocol/primitives/functions/hkdfsha256/)                                                                                  | Secret partagé, chaîne racine, clés de chiffrement, numéro de sécurité |
| Pas de chaîne           | HMAC-SHA-256 (RFC 2104) | [`hmacSha256`](/fr/reference/protocol/primitives/functions/hmacsha256/)                                                                                  | Chaînes symétriques du Double Ratchet                                  |
| Chiffrement authentifié | XChaCha20-Poly1305      | [`aeadEncrypt`](/fr/reference/protocol/primitives/functions/aeadencrypt/), [`aeadDecrypt`](/fr/reference/protocol/primitives/functions/aeaddecrypt/)     | Chaque message                                                         |

Toutes les clés font 32 octets. Une signature fait 64 octets, un nonce AEAD 24 octets, une étiquette d'authentification AEAD 16 octets.

## Pourquoi noble plutôt que WebCrypto

L'API WebCrypto du navigateur a été écartée pour quatre raisons :

- elle est asynchrone, alors que le protocole est écrit en fonctions pures et synchrones, rejouables octet pour octet dans les vecteurs de test ;
- elle n'a pas XChaCha20-Poly1305 ;
- elle n'a pas la conversion d'Ed25519 vers X25519 ;
- elle pousse vers des clés non extractibles, alors que la démo doit afficher les clés qu'elle utilise.

libsodium a été écartée parce qu'elle embarque un lourd module WebAssembly pour le même service. Les bibliothèques noble sont auditées, synchrones, déterministes et ne contiennent aucun code natif.

## Une seule clé d'identité pour signer et pour Diffie-Hellman

X3DH a besoin d'une clé d'identité qui signe la pré-clé signée et qui participe aussi à des échanges Diffie-Hellman. Signal le fait avec XEdDSA, un schéma de signature pour les clés X25519. Aucune bibliothèque retenue ne fournit XEdDSA, et l'écrire serait revenu à une primitive maison.

Ici, la clé d'identité est une paire de clés **Ed25519** :

- elle signe avec Ed25519, sans variante ;
- pour Diffie-Hellman, elle est convertie en la clé X25519 de la même paire avec [`ed25519PublicKeyToX25519`](/fr/reference/protocol/primitives/functions/ed25519publickeytox25519/) et [`ed25519PrivateKeyToX25519`](/fr/reference/protocol/primitives/functions/ed25519privatekeytox25519/), deux fonctions fournies par la bibliothèque.

Une seule paire de clés sert donc aux deux usages, comme avec XEdDSA, mais par la correspondance entre les deux formes de la courbe plutôt que par un schéma de signature dédié. La forme publiée de la clé d'identité, celle que les utilisateurs comparent, est la clé publique Ed25519.

## Le chiffrement authentifié en un seul appel

La spécification du Double Ratchet recommande AES-256-CBC avec HMAC-SHA-256. Ici un seul appel fait les deux : XChaCha20-Poly1305.

- La clé (32 octets) et le nonce (24 octets) sont tous deux dérivés de la clé de message avec HKDF, voir [`deriveCipherKeys`](/fr/reference/protocol/double-ratchet/functions/derivecipherkeys/).
- Une clé de message chiffre exactement un message : un nonce n'est donc jamais réutilisé sous une même clé.
- Le déchiffrement rend le texte en clair d'un message authentique, ou lève une erreur. Il ne rend jamais des octets dont l'authentification a échoué, et l'erreur ne dit pas quelle entrée était fausse.

## Les garde-fous des surcouches

- **Clés typées.** Une clé X25519, une clé Ed25519, un secret partagé et une clé symétrique sont des types TypeScript distincts : l'un ne peut pas passer pour l'autre. Ces types n'existent qu'à la compilation ; les constructeurs `as*` vérifient la taille des octets qui viennent du stockage ou du réseau.
- **Points d'ordre faible.** [`x25519DiffieHellman`](/fr/reference/protocol/primitives/functions/x25519diffiehellman/) refuse une clé du correspondant d'ordre faible, qui donnerait un secret partagé tout à zéro quelle que soit la clé privée (`WEAK_PUBLIC_KEY`).
- **Signatures strictes.** [`ed25519Verify`](/fr/reference/protocol/primitives/functions/ed25519verify/) applique les règles de décodage strictes de la RFC 8032 et rend `false`, sans lever d'erreur, sur une entrée non fiable de forme incorrecte.
- **Comparaison en temps constant.** [`constantTimeEqual`](/fr/reference/protocol/primitives/functions/constanttimeequal/) compare des suites d'octets sans s'arrêter à la première différence.
- **Aléa injectable.** La génération de clés prend une [`RandomSource`](/fr/reference/protocol/primitives/type-aliases/randomsource/). Le code de production utilise le générateur de la plateforme ; les tests et les vecteurs de test injectent une source déterministe.
- **Erreurs sans secrets.** Tout échec est une [`PrimitiveError`](/fr/reference/protocol/primitives/classes/primitiveerror/) avec un code stable. Son message ne contient jamais de clé, de texte en clair ni les octets refusés.

## Comment elles sont testées

Chaque primitive est vérifiée contre des vecteurs publiés : RFC 7748 pour X25519, RFC 8032 pour Ed25519, RFC 5869 pour HKDF, RFC 4231 pour HMAC, et le brouillon CFRG pour XChaCha20-Poly1305. Le chiffrement authentifié est aussi testé contre l'altération du texte chiffré, du nonce, des données associées et de la clé.
