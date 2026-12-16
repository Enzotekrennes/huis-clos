---
title: Modèle de menace et limites connues
description: Ce contre quoi le projet protège, ce contre quoi il ne protège pas, les limites connues et assumées, et ce qui n'a pas encore été vérifié.
---

:::danger[Non audité]
Aucune revue indépendante de la cryptographie ou du code n'a eu lieu. Le projet est un support pédagogique. Ne comptez pas sur lui pour protéger quoi que ce soit.
:::

## Ce qui est protégé, contre qui

| Adversaire                                             | Ce qu'il peut faire                                        | Ce qui l'arrête                                                                                                                                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Le relais, ou quiconque lit sa base                    | Lire les clés publiques, les enveloppes et les métadonnées | Il ne détient jamais de clé privée ni de secret partagé : il ne peut déchiffrer aucune enveloppe.                                                                                   |
| Le relais, qui altère ou rejoue des enveloppes         | Modifier, réordonner, perdre ou rejouer ce qu'il transmet  | Chaque message est authentifié avec son en-tête ; une enveloppe altérée ou rejouée est rejetée et la session continue de fonctionner. Un message perdu reste perdu.                 |
| Le relais, qui ment sur les clés                       | Servir un lot de clés qui n'est pas celui du correspondant | Rien dans le protocole. Seule la comparaison des [numéros de sécurité](/fr/protocol/verification/) en dehors du relais le détecte.                                                  |
| Quelqu'un qui copie un état de session                 | Lire ce que couvrent encore les clés copiées               | Les clés des messages passés ont été effacées ; la session se rétablit une fois que les deux côtés ont renouvelé leurs clés de cliquet. Voir [Vol de clé](/fr/protocol/key-theft/). |
| Un autre site web, à travers le navigateur du visiteur | Ouvrir une WebSocket vers le relais                        | Le contrôle de l'`Origin` le refuse ; la Content Security Policy tient les scripts étrangers hors de la page.                                                                       |
| Quelqu'un qui veut le pseudo d'un autre                | S'inscrire ou se reconnecter sous ce pseudo                | Le pseudo est lié à une clé d'identité ; chaque connexion signe un défi.                                                                                                            |
| Un client abusif                                       | Inonder une salle ou le relais                             | Des limites par trame, par connexion et par salle le ralentissent. Elles ne mettent pas les quotas gratuits hors d'atteinte.                                                        |

## Ce qui n'est pas protégé

### L'appareil

- **Les clés privées sont lisibles dans le navigateur.** Elles sont stockées dans IndexedDB en octets bruts, parce que la démo les affiche. Tout ce qui peut lire le stockage du site peut les lire : une autre personne sur le même profil de navigateur, une extension, un logiciel malveillant.
- **L'historique en clair est stocké aussi**, à côté des clés.
- **Rien n'expire localement.** Les clés, les sessions et l'historique restent jusqu'à « Quitter la salle » ou jusqu'à l'effacement des données du site. L'écran « Salle expirée » propose une nouvelle salle, pas l'effacement de ce que le navigateur détient encore pour l'ancienne.
- **Le mode pédagogique garde des secrets en mémoire.** Pour les afficher, l'onglet garde une copie des secrets de la session et de ses messages jusqu'au rechargement de la page. Tant qu'ils s'y trouvent, la confidentialité persistante de la spécification ne vaut pas pour cet onglet.
- **La simulation de vol de clé minimise un vrai vol.** Elle ne copie que l'état de la session. Un appareil volé livre aussi les clés d'identité et l'historique.

### Les métadonnées

- Le relais voit qui est dans une salle, qui est en ligne, qui écrit à qui, quand, et la taille de chaque enveloppe.
- Les en-têtes des messages sont en clair : la clé publique de cliquet et deux compteurs.
- L'hébergeur traite les adresses réseau. Les Durable Objects du relais ne sont rattachés à aucune juridiction.
- Tout participant d'une salle, intrus compris, peut ouvrir la vue serveur et y lire les pseudos, les clés publiques et les enveloppes en attente de la salle.

### L'identité

- Il n'y a pas de comptes. Un pseudo signifie « la première clé qui a inscrit ce nom dans cette salle », rien de plus.
- Sans comparaison des numéros de sécurité, le relais peut se faire passer pour n'importe qui.
- Le numéro de sécurité est calculé en un seul passage, sans les milliers d'itérations de hachage que Signal utilise pour rendre coûteuse la recherche de numéros ressemblants.

### Le protocole

- **La pré-clé signée n'est jamais renouvelée.** Un onglet garde la même aussi longtemps que vit son identité.
- **Rejeu d'un premier message sans clé à usage unique.** Un premier message construit à partir d'un lot de clés sans clé à usage unique peut être rejoué : rien n'est consommé par lui du côté du destinataire. Un relais peut forcer ce cas en servant des lots sans clé à usage unique, puis rejouer un tel message plus tard ; le destinataire adopterait la session périmée à la place de la session courante. La spécification nomme cette faiblesse ; ce projet n'a pas de contre-mesure.
- **Deux onglets sur une même identité.** Le verrou qui empêche deux onglets d'un navigateur de faire tourner la même identité repose sur l'API Web Locks. Quand le navigateur n'a pas cette API, ou refuse de servir le verrou, rien ne protège l'identité : deux onglets pourraient chiffrer depuis le même état, donc avec la même clé et le même nonce.
- **Les en-têtes ne sont pas chiffrés**, et les différences avec Signal listées sur [Le protocole en bref](/fr/protocol/overview/#différences-avec-signal) s'appliquent toutes.

### La disponibilité

- N'importe qui peut créer des salles, et une requête refusée compte quand même dans les quotas quotidiens de l'hébergeur. Les limites ralentissent les abus ; elles n'empêchent pas de pousser la démo jusqu'à sa limite quotidienne.
- Les connexions qui ne s'authentifient jamais sont fermées après 30 secondes, mais peuvent revenir aussi vite que le permet la limite par salle.
- Un message dont l'`envelope.send` reste sans réponse pendant 10 secondes est renvoyé, puis renvoyé encore après chaque nouveau délai dépassé, sans délai croissant et sans plafond, tant que la connexion tient.
- Si le quota de lignes écrites est épuisé, une salle expirée où personne ne revient garde ses données jusqu'à ce qu'une alarme ultérieure aboutisse. Elle n'est jamais servie entre-temps.
- La reconnaissance d'un quota épuisé repose sur le libellé d'une erreur que l'hébergeur ne documente pas. Quand l'hypothèse est fausse, le visiteur lit « relais injoignable » au lieu de « limite quotidienne atteinte ».

### La démo d'interception

L'intrus n'est pas une interception transparente : il lit, et sa cible ne reçoit rien. Un véritable attaquant rechiffrerait pour la cible. La démo montre comment une substitution de clé se détecte, pas à quel point elle peut être discrète.

## Pas encore vérifié

Le projet n'a pas été déployé publiquement au moment où ces lignes sont écrites. Les points suivants ne pouvaient se vérifier que sur un déploiement réel, ou sont restés en dehors des revues :

- les en-têtes de sécurité réellement servis sur l'adresse publique, y compris sur le repli vers `index.html` pour `/r/<roomId>` ;
- la forme réelle des erreurs de quota de l'hébergeur, et le comportement des alarmes et de la purge pendant qu'un quota est épuisé ;
- le fait que `connect-src 'self'` couvre bien `wss:` dans tous les navigateurs, Safari en particulier ;
- ce que l'hébergeur conserve de son côté : copies de sauvegarde des tables, métadonnées attachées aux journaux ;
- le comportement interne de la bibliothèque cryptographique sur les clés nulles et d'ordre faible, au-delà de ce que couvrent les tests du projet ;
- un audit des dépendances (`npm audit`) et une recherche de secrets dans l'historique git.

## Dette de code connue

Rien de ceci ne change ce que fait l'app ; la liste est là pour que personne ne le découvre par surprise.

- `src/features/conversation/engine.ts` et `worker/room-relay.ts` font chacun environ 2 000 lignes, et `src/app/room/ConversationScreen.tsx` environ 750. Ce sont des candidats au découpage.
- L'encodage base64url existe à deux endroits, `src/shared/base64url.ts` et la couche des primitives.
- Certains noms ne sont exportés que pour les tests, comme `localOpeningWins` et `formatSafetyNumber`.
- Les tests de parcours utilisent des attentes à durée fixe pour prouver que quelque chose ne se produit pas, et beaucoup de sélecteurs repèrent le texte par sous-chaîne.
