---
title: Décisions de conception
description: Les choix qui ont façonné le projet, les options écartées, et les conséquences que chacun a aujourd'hui.
---

Chaque entrée dit ce qui a été retenu, ce qui a été écarté, et pourquoi. Quand une décision a un coût visible, le coût est indiqué.

## Périmètre et stack

### Tout est du TypeScript écrit à la main

**Retenu :** du TypeScript sur mesure, du protocole au relais. **Écarté :** les plateformes d'automatisation.
**Pourquoi :** le code du protocole est l'objet du projet. Rien n'y est une automatisation.

### Une application monopage, sans rendu côté serveur

**Retenu :** Vite et React, servis comme fichiers statiques. **Écarté :** un framework avec rendu côté serveur ; du HTML et du JavaScript sans framework.
**Pourquoi :** il n'y a ni page rendue par un serveur ni donnée serveur à charger. Tout ce qui compte se passe dans le navigateur.

### Les bibliothèques noble pour toutes les primitives

**Retenu :** `@noble/curves`, `@noble/hashes`, `@noble/ciphers`. **Écarté :** WebCrypto ; libsodium.
**Pourquoi :** WebCrypto est asynchrone, n'a ni XChaCha20 ni la conversion d'Ed25519 vers X25519, et pousse vers des clés non extractibles, alors que la démo doit afficher ses clés. libsodium embarque du WebAssembly lourd pour le même service. Voir [Primitives](/fr/protocol/primitives/).

## Protocole

### Une clé d'identité Ed25519, convertie en X25519

**Retenu :** la clé d'identité signe avec Ed25519 et est convertie en X25519 pour Diffie-Hellman. **Écarté :** XEdDSA, comme Signal ; deux clés d'identité séparées.
**Pourquoi :** XEdDSA n'existe dans aucune des bibliothèques retenues, et l'écrire serait revenu à une primitive maison. La conversion est une fonction fournie par la bibliothèque.
**Coût :** un écart documenté avec Signal. Les vecteurs et les empreintes de ce projet ne correspondent pas à ceux d'une implémentation qui utilise XEdDSA.

### XChaCha20-Poly1305, avec la clé et le nonce dérivés de la clé de message

**Retenu :** un seul appel AEAD, clé et nonce dérivés par HKDF ; les données associées sont l'AD de X3DH suivies de l'en-tête. **Écarté :** AES-GCM ; l'AES-CBC avec HMAC de la spécification.
**Pourquoi :** un seul appel, lisible, et un nonce de 24 octets.

### Des en-têtes de message en clair

**Retenu :** les en-têtes sont authentifiés, pas chiffrés. **Écarté :** la variante à en-têtes chiffrés de la spécification.
**Pourquoi :** hors périmètre pour cette version.
**Coût :** le relais lit la clé de cliquet et les compteurs de chaque message. Voir [Ce que voit le relais](/fr/protocol/relay-visibility/).

### Des vecteurs de test maison, publiés

**Retenu :** les vecteurs des RFC pour les primitives ; des vecteurs déterministes produits par cette implémentation, et publiés, pour X3DH et le Double Ratchet. **Écarté :** des vecteurs officiels du protocole.
**Pourquoi :** les spécifications de Signal n'en publient pas.
**Coût :** les vecteurs figent cette implémentation ; ils ne prouvent pas la conformité à Signal.

## Relais

### Un Durable Object par salle, et un identifiant de salle aléatoire dans l'adresse

**Retenu :** une salle est un identifiant aléatoire de 128 bits ; chaque salle a sa propre instance de relais et sa propre base. **Écarté :** un relais global unique.
**Pourquoi :** les visiteurs sont isolés les uns des autres, une purge est une seule suppression, et la charge est répartie. Le lien de la salle sert aussi à ouvrir le second onglet.
**Coût :** le lien est l'accès à la salle. C'est pourquoi la page n'envoie aucun referrer et pourquoi le journal par requête de l'hébergeur est désactivé.

### Pas de comptes : un pseudo est lié à une clé

**Retenu :** un pseudo appartient à la première clé d'identité qui l'inscrit dans la salle, et chaque connexion signe un défi du relais. **Écarté :** un pseudo libre, sans preuve.
**Pourquoi :** personne ne peut reprendre le pseudo d'un autre, et le parcours du visiteur ne gagne aucune étape.

### Supprimer à l'accusé de réception, purger après 24 heures

**Retenu :** une enveloppe est supprimée quand son destinataire en accuse réception ; une salle entière est purgée après 24 heures sans activité. **Écarté :** conserver les données.
**Pourquoi :** le relais ne garde les clés et le texte chiffré que pour la livraison, et le stockage reste dans l'offre gratuite.

### Le relais ne retient rien d'une enveloppe livrée

**Retenu :** pas même l'identifiant d'une enveloppe dont on a accusé réception n'est gardé. **Écarté :** mémoriser ces identifiants jusqu'à la purge, pour dédoublonner un renvoi.
**Pourquoi :** « supprimé après livraison » doit rester strictement vrai, puisque la vue serveur le montre.
**Coût :** après une coupure au mauvais moment, un message renvoyé peut être livré deux fois. Le Double Ratchet rejette le second exemplaire, que la conversation affiche comme un doublon.

### Seule une connexion authentifiée maintient une salle en vie

**Retenu :** seule une connexion authentifiée compte comme activité, et une connexion qui ne s'authentifie pas en 30 secondes est fermée. **Écarté :** laisser n'importe quelle connexion repousser la purge.
**Pourquoi :** sinon, une douzaine de connexions muettes pourraient tenir une salle et empêcher sa purge.
**Coût :** le délai borne la durée de ces connexions, pas la fréquence de leur retour.

### La purge ne dépend pas de la seule alarme

**Retenu :** toute entrée dans une salle expirée la purge avant de la servir, et une alarme en échec est reprogrammée une heure plus tard. **Écarté :** l'alarme seule.
**Pourquoi :** une alarme perdue pendant qu'un quota était épuisé aurait laissé la salle en place indéfiniment.
**Coût :** si le quota épuisé est celui des lignes écrites, le réarmement échoue aussi ; une salle expirée où personne ne revient garde ses données, sans jamais les servir. Une vraie garantie demanderait un registre des salles et un déclencheur planifié.

### Des journaux minimaux, pas de journal par requête

**Retenu :** le Worker ne journalise que ses propres lignes : noms d'événements, codes d'erreur, comptes. Le journal automatique par requête de l'hébergeur et ses traces sont désactivés, et les versions envoyées n'ont pas d'adresse de prévisualisation. **Écarté :** les réglages par défaut de l'hébergeur.
**Pourquoi :** un journal par requête contient `/ws/<roomId>`, qui est l'accès à une salle.

## Démonstrations

### La vue serveur lit les vraies tables

**Retenu :** le panneau montre un instantané lu dans la base du relais et le flux en direct de ce que fait le relais. **Écarté :** une vue simulée dans le navigateur.
**Pourquoi :** l'affirmation que le serveur ne voit que du bruit doit être montrée, pas mise en scène.

### L'interception est un troisième participant et un relais qui se dit malveillant

**Retenu :** un intrus s'inscrit comme troisième participant ; le relais, dans un mode malveillant explicite, sert les clés de l'intrus à la place de celles de sa cible. **Écarté :** un relais qui déchiffre et rechiffre lui-même ; une simple explication en texte.
**Pourquoi :** le client normal est réutilisé tel quel, le relais ne détient toujours aucune clé privée, et l'écart des numéros de sécurité est réel.
**Coût :** l'intrus lit et la cible ne reçoit rien : ce n'est pas une interception transparente. Le mode ne se désactive pas avant la purge de la salle. Voir [L'intrus](/fr/protocol/intruder/).

### Le vol de clé est une vraie copie et de vraies tentatives de déchiffrement

**Retenu :** la simulation copie l'état réel de la session, puis essaie réellement de déchiffrer chaque message observé. **Écarté :** marquer les messages par une règle.
**Pourquoi :** ce qui s'affiche est une exécution, pas une affirmation. Voir [Vol de clé](/fr/protocol/key-theft/).

### Les traces pédagogiques restent en mémoire

**Retenu :** la trace complète d'une opération vit dans la mémoire de l'onglet ; la base du navigateur ne reçoit que sa partie publique. **Écarté :** enregistrer la trace complète.
**Pourquoi :** une trace contient des clés éphémères, des sorties Diffie-Hellman, le secret partagé et des clés de message. La stocker annulerait la confidentialité persistante et fausserait la simulation de vol de clé.
**Coût :** après un rechargement, les secrets des anciens messages ne peuvent plus être affichés.

## Contenu de l'app

### La page Chat Control suit les sources primaires

**Retenu :** la page explique un mécanisme (ce que demandait la proposition de 2022, pourquoi une analyse ne peut se faire que sur l'appareil, ce que cela change dans le modèle que montre la démo), puis l'état des textes à la date de rédaction. Chaque affirmation datée ou juridique porte sa source et la date de sa vérification. **Écarté :** le récit d'abord prévu pour la page, que les sources primaires contredisaient.
**Pourquoi :** la page est publique, factuelle et signée.

### Cette page est relue par l'auteur avant sa mise en ligne

**Retenu :** le texte est relu par l'auteur avant toute publication. **Écarté :** le publier directement.
**Pourquoi :** même raison : un contenu public et daté, sous un vrai nom.
