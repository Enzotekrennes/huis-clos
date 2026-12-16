# Glossary: English → French

Terms of the project, as the French pages of this site must translate them. The French column follows the French interface of the app (`src/app/strings.fr.ts`): when the interface names something, the documentation uses the same word.

Add a line for each new term before translating a page, and apply it everywhere.

## Never translated

Identifiers, file names, commands, environment variables, code and its comments, error codes (`DUPLICATE_MESSAGE`), frame names (`envelope.send`), and these proper names: X3DH, Double Ratchet, Diffie-Hellman, Ed25519, X25519, HKDF, HMAC, XChaCha20-Poly1305, WebSocket, Worker, Durable Object, IndexedDB, Chat Control.

## Protocol

| English                           | French                              | Note                                       |
| --------------------------------- | ----------------------------------- | ------------------------------------------ |
| end-to-end encryption             | chiffrement de bout en bout         |                                            |
| key agreement                     | accord de clés                      |                                            |
| identity key                      | clé d’identité                      |                                            |
| signed prekey                     | pré-clé signée                      |                                            |
| one-time prekey                   | clé à usage unique                  |                                            |
| prekey bundle, key bundle         | lot de clés                         | « lot de clés publiques » at first mention |
| stock (of one-time prekeys)       | réserve                             |                                            |
| ephemeral key                     | clé éphémère                        |                                            |
| shared secret                     | secret partagé                      |                                            |
| associated data                   | données associées                   |                                            |
| ratchet                           | cliquet                             |                                            |
| ratchet key                       | clé de cliquet                      |                                            |
| Diffie-Hellman ratchet            | cliquet Diffie-Hellman              |                                            |
| symmetric ratchet                 | cliquet symétrique                  |                                            |
| root key                          | clé racine                          |                                            |
| chain key                         | clé de chaîne                       |                                            |
| sending chain, receiving chain    | chaîne d’envoi, chaîne de réception |                                            |
| message key                       | clé de message                      |                                            |
| skipped key, key set aside        | clé mise de côté                    |                                            |
| header                            | en-tête                             | masculine                                  |
| plaintext                         | texte en clair, message en clair    |                                            |
| ciphertext                        | texte chiffré                       |                                            |
| authenticated encryption          | chiffrement authentifié             |                                            |
| authentication tag                | étiquette d’authentification        |                                            |
| session, session state            | session, état de la session         |                                            |
| initiator, recipient              | initiateur, destinataire            |                                            |
| replay                            | rejeu                               |                                            |
| out of order                      | dans le désordre                    |                                            |
| forward secrecy                   | confidentialité persistante         |                                            |
| post-compromise recovery          | récupération après compromission    |                                            |
| fingerprint                       | empreinte                           |                                            |
| safety number                     | numéro de sécurité                  |                                            |
| test vector                       | vecteur de test                     |                                            |
| educational trace, teaching trace | trace pédagogique                   |                                            |

## Relay and room

| English                          | French                                 | Note                                      |
| -------------------------------- | -------------------------------------- | ----------------------------------------- |
| relay                            | relais                                 |                                           |
| room                             | salle                                  |                                           |
| room link                        | lien de la salle                       |                                           |
| tab                              | onglet                                 |                                           |
| pseudo                           | pseudo                                 |                                           |
| participant                      | participant                            |                                           |
| correspondent                    | correspondant                          |                                           |
| envelope                         | enveloppe                              |                                           |
| envelope payload                 | contenu de l’enveloppe                 |                                           |
| frame                            | trame                                  |                                           |
| handshake                        | poignée de main                        |                                           |
| challenge                        | défi                                   |                                           |
| to acknowledge, acknowledgement  | accuser réception, accusé de réception |                                           |
| pending (envelope)               | en attente                             |                                           |
| purge, to purge                  | purge, purger                          | the interface says « effacé » to visitors |
| snapshot                         | instantané                             |                                           |
| event                            | événement                              |                                           |
| rate limit                       | limite de débit                        |                                           |
| quota, daily limit               | quota, limite quotidienne              |                                           |
| log                              | journal                                |                                           |
| deployment                       | déploiement                            |                                           |
| hosting platform                 | hébergeur                              |                                           |
| operator (who runs a deployment) | exploitant                             |                                           |
| health check                     | contrôle de santé                      |                                           |
| close code                       | code de fermeture                      |                                           |
| daily reset                      | remise à zéro quotidienne              |                                           |

## Demonstrations

| English              | French             | Note                        |
| -------------------- | ------------------ | --------------------------- |
| teaching mode        | mode pédagogique   | toggle label: « Pédagogie » |
| capricious network   | réseau capricieux  |                             |
| server view          | vue serveur        |                             |
| intruder             | intrus             |                             |
| target               | cible              |                             |
| to impersonate       | imiter             |                             |
| malicious mode       | mode malveillant   |                             |
| key theft            | vol de clé         |                             |
| attacker             | attaquant          |                             |
| readable, unreadable | lisible, illisible |                             |
| threat model         | modèle de menace   |                             |

## Code organisation

| English                                          | French             | Note                                                    |
| ------------------------------------------------ | ------------------ | ------------------------------------------------------- |
| feature (a folder of `src/features/`)            | domaine            |                                                         |
| boundary rule                                    | règle de frontière |                                                         |
| engine                                           | moteur             |                                                         |
| key store                                        | magasin de clés    |                                                         |
| store (IndexedDB object store, observable store) | magasin            |                                                         |
| namespace                                        | espace de noms     |                                                         |
| lock                                             | verrou             |                                                         |
| fixture                                          | jeu d’essai        |                                                         |
| dictionary (interface texts)                     | dictionnaire       |                                                         |
| wrapper (thin layer over a library)              | surcouche          | never « enveloppe », which is the envelope of a message |

## Interface labels

Quoted exactly as the app shows them.

| English interface                                                            | French interface                                                                |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Create a room                                                                | Créer une salle                                                                 |
| Leave the room                                                               | Quitter la salle                                                                |
| Teaching mode                                                                | Pédagogie                                                                       |
| Server view                                                                  | Vue serveur                                                                     |
| Simulate a key theft                                                         | Simuler un vol de clé                                                           |
| Advanced role: the intruder                                                  | Rôle avancé : l’intrus                                                          |
| Identical: mark as verified                                                  | Identiques : marquer comme vérifié                                              |
| They differ                                                                  | Ils diffèrent                                                                   |
| Unverified, Verified, Key changed                                            | Non vérifié, Vérifié, Clé changée                                               |
| Room full                                                                    | Salle pleine                                                                    |
| Room expired                                                                 | Salle expirée                                                                   |
| The relay is unreachable.                                                    | Le relais est injoignable.                                                      |
| Data and privacy                                                             | Données et confidentialité                                                      |
| Chat Control and end-to-end encryption                                       | Chat Control et le chiffrement de bout en bout                                  |
| Educational project, not audited: do not use it for sensitive conversations. | Projet pédagogique, non audité : ne l’utilisez pas pour des échanges sensibles. |
