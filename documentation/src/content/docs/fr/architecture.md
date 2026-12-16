---
title: Architecture
description: Comment le code est découpé en domaines, la règle d'import qui les sépare, le trajet d'un message d'un onglet à l'autre, et ce que chaque côté stocke.
---

Le projet est un seul dépôt avec deux programmes construits et servis ensemble :

- une **page** : une application React monopage, construite avec Vite, qui fait toute la cryptographie dans le navigateur ;
- un **Worker** : un Worker Cloudflare qui sert la page comme fichiers statiques et fait tourner le relais, un Durable Object par salle.

Les deux sont en TypeScript strict. Il n'y a ni rendu côté serveur, ni système de comptes, ni base de données en dehors des Durable Objects.

## Dossiers

```
src/
  protocol/        Pure TypeScript: primitives, x3dh, double-ratchet, fingerprint, attacker
  shared/          What the page and the relay agree on: frame schemas, limits, security headers
  features/        One folder per domain of the page
    i18n/            Languages, provider, selector
    keystore/        IndexedDB: keys, sessions, history; the identity of a tab
    relay-client/    WebSocket transport, reconnection, outage diagnosis
    conversation/    The engine: sessions, sending, receiving
    pedagogy/        Teaching mode: views of the traces, capricious network
    server-view/     Store and panel of the server view
    verification/    Safety numbers and verification status
    key-theft/       Key-theft simulation
    chat-control/    Content of the Chat Control page
  components/ui/   Generic components, without business logic
  app/             Screens, routing, dictionaries (strings.fr.ts, strings.en.ts)
  styles/          Design tokens, fonts, global styles
worker/            index.ts (HTTP routes), room-relay.ts (the Durable Object)
test-vectors/      Published vectors of X3DH and the Double Ratchet
e2e/               Playwright journeys
scripts/           Deployment check, recording of the demo
```

## Qui peut importer quoi

Les dépendances vont dans un seul sens :

```
app  →  features  →  protocol
 │         │
 │         └────→  shared  ←────  worker
 └──→  components/ui
```

- **`protocol/`** ne dépend de rien d'autre dans le projet. Il n'a ni DOM, ni réseau, ni stockage, et tourne sous Node comme dans le navigateur.
- **`shared/`** contient ce sur quoi les deux côtés doivent s'accorder. Les schémas de trames sont écrits une seule fois, avec Zod, et validés aux deux bouts.
- **`worker/`** n'importe que `shared/`. Il ne charge jamais la bibliothèque du protocole ni un domaine : le relais vérifie des signatures et déplace des contenus opaques, rien d'autre.
- **`features/`** utilisent le protocole et `shared/`. Chaque domaine expose une API publique dans son `index.ts`.
- **`app/`** assemble les domaines en écrans.

### La règle de frontière

Dans `src/`, un domaine s'importe par son `index.ts`, jamais par l'un de ses fichiers internes. ESLint l'impose (`no-restricted-imports` dans `eslint.config.js`) : `npm run lint` échoue sur un raccourci. S'il manque quelque chose dans un `index.ts`, la correction est de l'y exporter.

Deux précisions :

- Un domaine peut contenir un dossier `testing/` de jeux d'essai (un relais simulé, un banc de test). Ils sont laissés hors de l'`index.ts` exprès et ne peuvent être importés que par des fichiers de test : rien de réservé aux tests ne finit dans le bundle.
- Les tests de `worker/` et de `e2e/` sont en dehors de la règle : ils tournent hors de l'app et importent exprès des fichiers isolés d'un domaine.

Les couches de `protocol/` suivent la même convention, chacune par son `index.ts`.

## Un moteur par onglet

Le centre de la page est le [`ConversationEngine`](/fr/reference/features/conversation/classes/conversationengine/). C'est tout ce que fait un onglet en tant qu'une identité, une paire `roomId/pseudo`, et il ne contient pas de React. Il relie trois choses :

- le protocole (X3DH, Double Ratchet) ;
- le magasin de clés (IndexedDB) ;
- le client du relais (WebSocket).

Il publie un instantané immuable de son état à chaque changement, que l'interface affiche. Toute opération qui lit ou écrit une session passe par une seule file d'attente : deux messages ne font jamais avancer le même état de cliquet en même temps.

Les domaines annexes se branchent sur le moteur sans le modifier : le magasin de vérification lit les clés d'identité, le magasin du vol de clé lit l'état sérialisé de la session, le magasin de la vue serveur utilise la connexion au relais. L'intrus est le même moteur, démarré avec une option de plus.

## Le trajet d'un message

Alice écrit à Bob. Bob peut être hors ligne.

1. **Entrer dans la salle.** Chaque onglet génère une clé d'identité, une pré-clé signée et des clés à usage unique. Les moitiés privées vont dans IndexedDB. Les moitiés publiques partent au relais dans une trame `register`, avec la signature du défi du relais.
2. **Ouvrir la session.** Le moteur d'Alice n'a pas de session avec Bob : il envoie `bundle.request`. Le relais répond avec le lot de clés de Bob et supprime la clé à usage unique qu'il a remise. Alice vérifie la signature, exécute X3DH et initialise le Double Ratchet.
3. **Chiffrer.** Le texte et son heure d'envoi sont encodés, chiffrés avec une clé de message et placés dans un contenu d'enveloppe, avec l'en-tête initial X3DH pour un premier message.
4. **Stocker, puis envoyer.** Le message est écrit dans IndexedDB comme `pending`, dans la même transaction que l'état de session avancé. Alors seulement `envelope.send` est envoyé. Un message est chiffré exactement une fois : après une coupure ou un rechargement, c'est la même enveloppe qui repart.
5. **Relayer.** Le relais stocke l'enveloppe, répond `envelope.accepted`, et la livre aussitôt si Bob est connecté. Sinon elle attend dans la file.
6. **Recevoir.** Le moteur de Bob ouvre le contenu. Pour un premier message, il exécute X3DH côté destinataire. Il déchiffre, puis écrit le nouvel état de session, le message et la suppression de la clé à usage unique consommée dans une seule transaction.
7. **Accuser réception.** C'est seulement après cette écriture que Bob envoie `envelope.ack`. Le relais supprime l'enveloppe et n'en garde aucune trace.

Une enveloppe qui ne se déchiffre pas est enregistrée comme rejetée, sans aucun texte en clair, et fait aussi l'objet d'un accusé de réception, pour que le relais ne la livre pas indéfiniment. La session reste intacte.

### La livraison a lieu au moins une fois

Le relais livre de nouveau une enveloppe sans accusé de réception après chaque reconnexion. Le moteur reconnaît un identifiant d'enveloppe qu'il a déjà traité et se contente d'en accuser réception de nouveau.

Dans l'autre sens, un renvoi porte un identifiant choisi par le client. Le relais ne le reconnaît que tant que le premier exemplaire attend encore dans sa file. Une fois cet exemplaire livré et son accusé reçu, le relais l'a oublié et stocke le renvoi comme une nouvelle enveloppe. Le Double Ratchet du destinataire refuse ce second exemplaire, que la conversation liste comme une enveloppe rejetée (`DUPLICATE_MESSAGE`) à côté du message déjà lu. C'est le prix d'un relais qui ne garde rien d'un message livré.

## Ce que stocke le navigateur

| Où                            | Clé                              | Contenu                                                                                                      | Durée de vie                                                     |
| ----------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| IndexedDB, magasin `identity` | `roomId/pseudo`                  | Paire de clés d'identité, paire de la pré-clé signée, paires des clés à usage unique inutilisées             | Jusqu'à « Quitter la salle » ou l'effacement des données du site |
| IndexedDB, magasin `sessions` | `roomId/pseudo` et correspondant | État sérialisé du Double Ratchet, clé d'identité du correspondant, données associées, statut de vérification | Idem                                                             |
| IndexedDB, magasin `messages` | `roomId/pseudo` et correspondant | Historique en clair, état de livraison, partie publique de la trace de chaque message                        | Idem                                                             |
| `sessionStorage`              | Par onglet                       | La salle et le pseudo de l'onglet, l'état du mode pédagogique, la cible d'un onglet intrus                   | Jusqu'à la fermeture de l'onglet                                 |
| `localStorage`                | Une entrée                       | La langue choisie, une fois que le visiteur en a choisi une                                                  | Jusqu'à effacement                                               |

À savoir :

- **Une seule base pour tout le navigateur.** Les enregistrements se distinguent par leur espace de noms `roomId/pseudo` : deux onglets d'un même navigateur ne lisent jamais les enregistrements l'un de l'autre.
- **Deux onglets sont deux personnes.** L'identité d'un onglet est dans `sessionStorage`, qui est propre à chaque onglet.
- **Un onglet par identité.** Les onglets partagent IndexedDB : le moteur prend donc un verrou exclusif au nom de son identité (API Web Locks) tant qu'il tourne. Un second onglet qui choisit le même pseudo dans la même salle est refusé au lieu de reprendre l'identité.
- **Écritures atomiques.** Un message et l'état de session qui l'a produit sont écrits ensemble, ou pas du tout.
- **Les traces ne sont pas stockées entières.** Une trace pédagogique contient des clés éphémères, des sorties Diffie-Hellman et des clés de message. Seule sa partie publique est enregistrée : en-tête, texte chiffré et identifiants d'étapes. Après un rechargement, la trace d'un message plus ancien dit que ses secrets ont été effacés de l'onglet et que seule sa partie publique, celle que le relais a vue, a été gardée.
- **Quitter efface.** « Quitter la salle » supprime les clés, les sessions et l'historique de cette identité en une seule transaction. Le relais garde les clés publiques jusqu'à l'expiration de la salle.

Les clés privées sont lisibles dans IndexedDB par construction : la démo les affiche. C'est l'une des raisons pour lesquelles le projet ne doit pas servir à des échanges sensibles.

## Langues

L'interface existe en français et en anglais. Une première visite est toujours en français, quoi que demande le navigateur ; seul un choix explicite passe à l'anglais. Tous les textes vivent dans un dictionnaire typé (`src/app/strings.fr.ts`, `src/app/strings.en.ts`) : le dictionnaire anglais doit correspondre au français clé pour clé, si bien qu'un dictionnaire incomplet ne compile pas.

## En-têtes de sécurité

La page est livrée avec une Content Security Policy stricte : tout est refusé, puis les scripts, les styles, les polices, les connexions et les images sont autorisés depuis la seule origine de la page. Aucune directive ne porte `'unsafe-inline'` ni `'unsafe-eval'`. La page ne s'affiche jamais dans un cadre, n'envoie aucun referrer, et refuse les fonctions du navigateur dont elle ne se sert pas.

Les en-têtes sont définis une seule fois, dans `src/shared/security-headers.ts`, et appliqués à trois endroits : par le Worker sur chaque réponse qu'il construit, par `public/_headers` sur les fichiers statiques (un test garde ce fichier identique à la définition), et par le serveur de développement, qui assouplit deux directives pour le rechargement à chaud seulement.
